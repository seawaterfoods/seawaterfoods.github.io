/**
 * AI 客服可呼叫的工具（OpenAI function calling 格式）
 *
 * 設計參考 linyork/customer-service 的 Tools.gs：
 * - 工具一律回傳 { ok, ... }，失敗時 ok=false 附 error，讓模型分得出「查不到」與「出錯」
 * - 身分邊界：tctx（visitorId、登入的會員）由系統注入，不是模型的參數，模型無法冒用別人查單或取消
 * - 下單前比對商品編號與品名，防止模型記錯編號訂到別的商品
 * - 回給模型的訂單資料不含手機、地址等個資
 *
 * definitions() 與 execute() 的 switch 必須一起改。
 *
 * Java 對照：Spring AI 的 @Tool 方法（ToolCallback），ToolContext 帶入系統身分
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var tools = {};
  var PAYMENTS = ['信用卡', '轉帳'];

  function fn(name, description, properties, required) {
    return { type: 'function', function: { name: name, description: description,
      parameters: { type: 'object', properties: properties || {}, required: required || [] } } };
  }

  tools.definitions = function () {
    return [
      fn('search_products', '搜尋上架商品。keyword 比對品名、產地、分類、說明；不給 keyword 則列出全部。回傳含價格與庫存。',
        { keyword: { type: 'string', description: '關鍵字，例如「蝦」「澎湖」「火鍋」' } }),
      fn('get_product', '取得單一商品的完整資訊（價格、庫存、規格、說明）。',
        { product_id: { type: 'string', description: '商品編號，例如 P003' } }, ['product_id']),
      fn('create_order', '建立訂單。⚠️ 只能在客人看過完整摘要（品名、數量、金額、收件資料、付款方式）並明確回覆確認之後呼叫。',
        {
          items: { type: 'array', description: '購買的商品', items: { type: 'object', properties: {
            product_id: { type: 'string', description: '商品編號，必須來自 search_products / get_product 的結果' },
            name: { type: 'string', description: '品名（系統會比對編號與品名是否一致）' },
            qty: { type: 'integer', description: '數量' } }, required: ['product_id', 'name', 'qty'] } },
          customer_name: { type: 'string', description: '收件人姓名' },
          phone: { type: 'string', description: '收件人手機，09 開頭 10 碼' },
          address: { type: 'string', description: '收件地址' },
          payment: { type: 'string', enum: PAYMENTS, description: '付款方式' },
          note: { type: 'string', description: '備註，可省略' }
        }, ['items', 'customer_name', 'phone', 'address', 'payment']),
      fn('list_my_orders', '列出這位客人的訂單（在這個對話中下的單；已登入會員則含會員訂單）。'),
      fn('lookup_order', '用訂單編號查詢訂單狀態。不是這位客人自己的單，需要下單時的手機。',
        { order_id: { type: 'string', description: '訂單編號，例如 SW20261205A1B2' },
          phone: { type: 'string', description: '下單手機（客人自己的單可省略）' } }, ['order_id']),
      fn('cancel_order', '取消訂單（僅限待付款）。⚠️ 呼叫前必須先跟客人確認要取消哪一張。',
        { order_id: { type: 'string', description: '訂單編號' },
          phone: { type: 'string', description: '下單手機（客人自己的單可省略）' } }, ['order_id']),
      fn('request_human', '轉接真人客服。客人要求真人、抱怨、退換貨爭議、指定到貨日等你無法決定的事情時使用。',
        { reason: { type: 'string', description: '轉接原因，一句話摘要' } }, ['reason'])
    ];
  };

  function slimProduct(p) {
    var v = ctx.productView(p);
    return { id: v.id, name: v.name, category: v.category, origin: v.origin, unit: v.unit,
      price: v.price, stock: v.stock, in_stock: v.stock > 0, description: v.description };
  }

  /** 給模型看的訂單：不含手機、地址、Email */
  function slimOrder(o) {
    var v = ctx.orderView(o);
    return { order_id: v.order_id, status: v.status, created_at: v.created_at, payment: v.payment,
      items: v.items.map(function (i) { return { name: i.name, qty: i.qty, amount: i.amount }; }),
      shipping: v.shipping, total: v.total };
  }

  function norm(s) { return String(s || '').replace(/[（）()《》「」\s]/g, '').toLowerCase(); }

  /** 編號與品名必須對得上；容忍少打幾個字（「草蝦」對「活凍草蝦」） */
  tools.checkItemNames = function (items) {
    if (!Array.isArray(items) || !items.length) return null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var p = ctx.find('products', 'id', it.product_id);
      var want = norm(it.name), have = p ? norm(p.name) : '';
      if (!want) return '品項缺少品名，請附上品名讓系統核對編號';
      if (!p || (have.indexOf(want) < 0 && want.indexOf(have) < 0)) {
        return '商品編號與品名不符：' + it.product_id + (p ? ' 是「' + p.name + '」' : ' 不存在') + '，不是「' + it.name +
          '」。請先用 search_products 查出正確編號，並且不要告訴客人已下單。';
      }
    }
    return null;
  };

  /** 這位客人能不能不提供手機就存取這張訂單 */
  function ownsOrder(o, tctx) {
    return !!o && ((o.chat_session && o.chat_session === tctx.visitorId) || (tctx.user && o.user_id === tctx.user.id));
  }

  function loadForChat(orderId, phone, tctx) {
    var o = ctx.find('orders', 'order_id', String(orderId || '').trim().toUpperCase());
    if (ownsOrder(o, tctx)) return o;
    if (!phone) return { error: '這不是此對話中的訂單，請提供下單手機以驗證身分' };
    try { return ctx.loadOwnedOrder(orderId, null, String(phone).replace(/[-\s]/g, '')); }
    catch (e) { return { error: e.message }; }
  }

  /**
   * @param tctx { visitorId, user, channel, displayName }：系統注入，模型碰不到
   */
  tools.execute = function (name, args, tctx) {
    args = args || {};
    try {
      switch (name) {
        case 'search_products': {
          var kw = String(args.keyword || '').trim().toLowerCase();
          var list = ctx.repo.list('products').filter(function (p) { return ctx.bool(p.active); }).filter(function (p) {
            if (!kw) return true;
            return [p.name, p.origin, p.category, p.description].join(' ').toLowerCase().indexOf(kw) >= 0;
          });
          return { ok: true, count: list.length, products: list.map(slimProduct) };
        }
        case 'get_product': {
          var p = ctx.find('products', 'id', String(args.product_id || '').toUpperCase());
          if (!p || !ctx.bool(p.active)) return { ok: false, error: '查無此商品編號：' + args.product_id };
          return { ok: true, product: slimProduct(p) };
        }
        case 'create_order': {
          var mismatch = tools.checkItemNames(args.items);
          if (mismatch) return { ok: false, error: mismatch };
          // 冪等鍵：同一個對話、同一天、同樣內容只會成立一張訂單（模型重複呼叫工具也不會重複下單）
          var key = ShopCrypto.sha256Hex([tctx.visitorId, ctx.nowText().slice(0, 10), JSON.stringify(args.items),
            args.phone, args.address].join('|')).slice(0, 24);
          var r = ctx.call('createOrder', {
            requestId: 'chat-' + key,
            items: (args.items || []).map(function (i) { return { product_id: i.product_id, qty: i.qty }; }),
            customer_name: args.customer_name, phone: String(args.phone || '').replace(/[-\s]/g, ''),
            address: args.address, payment: args.payment, note: args.note
          }, tctx.user, { chatSession: tctx.visitorId });
          var o = slimOrder(ctx.find('orders', 'order_id', r.order.order_id));
          o.duplicated = !!r.duplicated;
          o.next_step = args.payment === '轉帳'
            ? '請於 3 天內轉帳至 海味銀行（999）0000-1234-5678'
            : '請到網站右上角「查訂單」輸入訂單編號與手機，完成信用卡付款';
          return { ok: true, order: o };
        }
        case 'list_my_orders': {
          var mine = ctx.repo.list('orders').filter(function (x) { return ownsOrder(x, tctx); })
            .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
          return { ok: true, count: mine.length, orders: mine.slice(0, 5).map(slimOrder) };
        }
        case 'lookup_order': {
          var f = loadForChat(args.order_id, args.phone, tctx);
          return f.error ? { ok: false, error: f.error } : { ok: true, order: slimOrder(f) };
        }
        case 'cancel_order': {
          var c = loadForChat(args.order_id, args.phone, tctx);
          if (c.error) return { ok: false, error: c.error };
          ctx.transitionOrder(c.order_id, ctx.ORDER_STATUS.CANCELLED,
            { type: 'owner', name: (tctx.displayName || '客人') + '（AI 客服）' }, '客人透過 AI 客服取消');
          return { ok: true, order: slimOrder(ctx.find('orders', 'order_id', c.order_id)) };
        }
        case 'request_human': {
          ctx.chatHandoff(tctx.visitorId, String(args.reason || 'AI 判斷需要真人').slice(0, 100));
          return { ok: true, message: '已轉接真人客服，客服人員會在服務時間（週一至週五 10:00–18:00）回覆' };
        }
        default:
          return { ok: false, error: '未知的工具：' + name };
      }
    } catch (e) {
      // 業務錯誤（庫存不足、狀態不允許…）照實告訴模型；其他錯誤不外洩細節
      if (e && e.isShopError) return { ok: false, error: e.message };
      if (ctx.deps.logError) ctx.deps.logError(e, { tool: name });
      return { ok: false, error: '系統暫時無法處理，請稍後再試' };
    }
  };

  ctx.chatTools = tools;
});
