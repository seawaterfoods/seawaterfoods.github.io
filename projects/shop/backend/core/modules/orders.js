/**
 * 訂單模組：下單（防超賣 + 冪等）、訂單狀態機、我的訂單、訪客查單、取消。
 *
 * 狀態機：
 *   待付款 ──付款/管理員──▶ 已付款 ──管理員──▶ 已出貨 ──管理員──▶ 已完成
 *     │                       │
 *     └──本人/管理員──▶ 已取消 ◀──管理員（退款）
 *   取消時會把庫存加回去。
 *
 * Java 對照：OrderService + @Transactional + 悲觀鎖（SELECT ... FOR UPDATE）
 *           或樂觀鎖（@Version）、Idempotency-Key + 唯一索引、狀態機 enum
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var PHONE = /^09\d{8}$/;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var PAYMENTS = ['信用卡', '轉帳'];

  var S = { PENDING: '待付款', PAID: '已付款', SHIPPED: '已出貨', DONE: '已完成', CANCELLED: '已取消' };

  /** 合法轉換：目前狀態 → { 目標狀態: [允許的操作者類型] } */
  var TRANSITIONS = {};
  TRANSITIONS[S.PENDING] = {}; TRANSITIONS[S.PENDING][S.PAID] = ['payment', 'admin']; TRANSITIONS[S.PENDING][S.CANCELLED] = ['owner', 'admin', 'system'];
  TRANSITIONS[S.PAID] = {}; TRANSITIONS[S.PAID][S.SHIPPED] = ['admin']; TRANSITIONS[S.PAID][S.CANCELLED] = ['admin'];
  TRANSITIONS[S.SHIPPED] = {}; TRANSITIONS[S.SHIPPED][S.DONE] = ['admin'];

  ctx.ORDER_STATUS = S;
  ctx.ORDER_TRANSITIONS = TRANSITIONS;

  // ---------- 輸出格式 ----------
  function parseHistory(h) {
    try { return JSON.parse(h || '[]'); } catch (e) { return []; }
  }

  function maskPhone(p) { p = String(p || ''); return p.length >= 10 ? p.slice(0, 4) + '***' + p.slice(-3) : p; }

  ctx.orderView = function (o, opt) {
    opt = opt || {};
    var items = ctx.repo.list('order_items').filter(function (i) { return i.order_id === o.order_id; });
    var status = o.status;
    var next = Object.keys(TRANSITIONS[status] || {});
    return {
      order_id: o.order_id, status: status, next: next,
      created_at: o.created_at, updated_at: o.updated_at,
      customer_name: opt.maskName ? ctx.maskName(o.customer_name) : o.customer_name, phone: opt.full ? o.phone : maskPhone(o.phone),
      email: opt.full ? o.email : '', address: opt.full ? o.address : '',
      payment: o.payment, note: opt.full ? o.note : '',
      subtotal: Number(o.subtotal), shipping: Number(o.shipping), total: Number(o.total),
      is_member: !!o.user_id,
      items: items.map(function (i) {
        return { product_id: i.product_id, name: i.name, unit: i.unit, price: Number(i.price), qty: Number(i.qty), amount: Number(i.amount) };
      }),
      history: parseHistory(o.history).map(function (h) {
        if (opt.maskName) h.by = ctx.maskName(h.by);   // 訪客自己取消時，歷程會記下收件人姓名
        return h;
      })
    };
  };

  function newOrderId() {
    var d = ctx.nowText().slice(0, 10).replace(/-/g, '');
    for (var i = 0; i < 5; i++) {
      // 8 位 hex（每天 43 億種）：配合查單失敗次數限制，訂單編號猜不到
      var id = 'SW' + d + ctx.randomHex(8).toUpperCase();
      if (!ctx.find('orders', 'order_id', id)) return id;
    }
    throw new Error('無法產生訂單編號');
  }

  // ---------- 狀態轉換（給其他模組共用） ----------
  /**
   * @param actor { type: 'owner'|'admin'|'payment'|'system', name: '顯示名稱' }
   */
  ctx.transitionOrder = function (orderId, to, actor, note) {
    var result = ctx.withLock(function () {
      var o = ctx.find('orders', 'order_id', orderId);
      if (!o) throw ctx.error('NOT_FOUND', '查無此訂單');
      var allowed = (TRANSITIONS[o.status] || {})[to];
      if (!allowed) throw ctx.error('CONFLICT', '訂單目前為「' + o.status + '」，不能改為「' + to + '」');
      if (allowed.indexOf(actor.type) < 0) throw ctx.error('FORBIDDEN', '沒有權限將訂單改為「' + to + '」');

      if (to === S.CANCELLED) restoreStock(orderId);   // 取消要把庫存加回去

      var history = parseHistory(o.history);
      history.push({ status: to, at: ctx.nowText(), by: actor.name || actor.type, note: note || '' });
      var updated = ctx.repo.update('orders', 'order_id', orderId, {
        status: to, history: JSON.stringify(history), updated_at: ctx.nowText()
      });
      return { from: o.status, order: updated };
    });
    var view = ctx.orderView(result.order, { full: true });
    ctx.publish('order:status', { order: view, from: result.from, to: to, actor: actor });
    return view;
  };

  function restoreStock(orderId) {
    ctx.repo.list('order_items').filter(function (i) { return i.order_id === orderId; }).forEach(function (i) {
      var p = ctx.find('products', 'id', i.product_id);
      if (p) ctx.repo.update('products', 'id', p.id, { stock: Number(p.stock) + Number(i.qty), updated_at: ctx.nowText() });
    });
  }

  // 以手機驗證查單／取消／付款：同一支手機 15 分鐘內猜錯 10 次就暫停，防止逐一猜訂單編號
  var LOOKUP_MAX_FAILS = 10, LOOKUP_LOCK_SEC = 15 * 60;
  function lookupKey(phone) { return 'order-fail:' + String(phone).trim(); }

  /** 訂單擁有者檢查：會員看 user_id，訪客需提供下單手機 */
  ctx.loadOwnedOrder = function (orderId, user, phone) {
    var counter = ctx.deps.counter;
    if (phone && counter && counter.get(lookupKey(phone)) >= LOOKUP_MAX_FAILS) {
      throw ctx.error('TOO_MANY_REQUESTS', '查詢失敗次數過多，請 15 分鐘後再試');
    }
    var o = ctx.find('orders', 'order_id', String(orderId || '').trim().toUpperCase());
    var byUser = o && user && (o.user_id === user.id || ctx.isFullAdmin(user));
    var byPhone = o && phone && String(o.phone) === String(phone).trim();
    if (!byUser && !byPhone) {
      if (phone && counter) counter.incr(lookupKey(phone), LOOKUP_LOCK_SEC);
      // 不存在與不屬於你回同一個錯誤，避免被用來猜訂單編號
      throw ctx.error('NOT_FOUND', '查無此訂單，請確認訂單編號與手機');
    }
    return o;
  };

  /** 呼叫者是不是這張訂單的本人（會員本人、完整管理員，或提供了下單手機） */
  ctx.ownsOrder = function (o, user, phone) {
    return !!o && ((user && (o.user_id && o.user_id === user.id || ctx.isFullAdmin(user))) ||
      (!!phone && String(o.phone) === String(phone).trim()));
  };

  // ---------- 下單 ----------
  function parseItems(raw) {
    if (!Array.isArray(raw) || !raw.length) throw ctx.error('BAD_REQUEST', '購物車是空的');
    if (raw.length > 30) throw ctx.error('BAD_REQUEST', '品項太多');
    var merged = Object.create(null);   // 沒有原型：product_id 是 "__proto__" 也只是一般的鍵
    raw.forEach(function (it) {
      var id = ctx.text(it && it.product_id, '商品編號', { max: 20 });
      merged[id] = (merged[id] || 0) + ctx.int(it.qty, '數量', 1, ctx.config.maxQtyPerItem);
    });
    var lines = Object.keys(merged).map(function (id) {
      if (merged[id] > ctx.config.maxQtyPerItem) throw ctx.error('BAD_REQUEST', '單一商品最多 ' + ctx.config.maxQtyPerItem + ' 件');
      return { product_id: id, qty: merged[id] };
    });
    if (!lines.length) throw ctx.error('BAD_REQUEST', '購物車是空的');
    return lines;
  }

  /**
   * 下單限流（只在 Live 模式由 config 開啟；瀏覽器 Demo 的資料只在自己電腦上，不需要）：
   *   orderRateMax       全站每 10 分鐘最多幾張新訂單（GAS 拿不到客人 IP，只能做全站上限）
   *   maxPendingPerPhone 同一支手機最多同時有幾張待付款訂單
   * 搭配 expirePendingOrders 讓未付款訂單過期回補庫存，避免有人用大量未付款訂單把庫存鎖死。
   */
  function checkOrderRate() {
    var max = Number(ctx.config.orderRateMax) || 0;
    if (max && ctx.deps.counter && ctx.deps.counter.incr('order:create', 600) > max) {
      throw ctx.error('TOO_MANY_REQUESTS', '目前下單人數較多，請稍後再試');
    }
  }
  function checkPendingPerPhone(phone) {
    var max = Number(ctx.config.maxPendingPerPhone) || 0;
    if (!max) return;
    var n = ctx.repo.list('orders').filter(function (o) { return String(o.phone) === phone && o.status === S.PENDING; }).length;
    if (n >= max) throw ctx.error('CONFLICT', '這支手機已有 ' + n + ' 張待付款訂單，請先付款或取消後再下單');
  }

  ctx.route('createOrder', 'public', function (req, user, meta) {
    var requestId = ctx.text(req.requestId, 'requestId', { max: 64, pattern: /^[\w-]+$/ });
    var lines = parseItems(req.items);
    var customer = {
      name: ctx.text(req.customer_name, '收件人姓名', { max: 30 }),
      phone: ctx.text(req.phone, '手機', { pattern: PHONE }),
      address: ctx.text(req.address, '收件地址', { max: 120 }),
      email: ctx.text(req.email || (user && user.email), 'Email', { optional: true, max: 120, pattern: EMAIL }),
      note: ctx.text(req.note, '備註', { optional: true, max: 200 })
    };
    var payment = ctx.text(req.payment, '付款方式');
    if (PAYMENTS.indexOf(payment) < 0) throw ctx.error('BAD_REQUEST', '付款方式只能是：' + PAYMENTS.join('、'));

    var created = ctx.withLock(function () {
      // 1. 冪等：同一個 requestId 只會建立一筆訂單
      var dup = ctx.find('orders', 'request_id', requestId);
      if (dup) return { order: dup, duplicated: true };
      checkOrderRate();                     // 冪等重送不算次數，所以放在查重之後
      checkPendingPerPhone(customer.phone);

      // 2. 在鎖內讀取最新庫存並檢查（價格一律用資料庫的）
      var products = lines.map(function (l) {
        var p = ctx.find('products', 'id', l.product_id);
        if (!p || !ctx.bool(p.active)) throw ctx.error('BAD_REQUEST', '商品 ' + l.product_id + ' 已下架');
        if (Number(p.stock) < l.qty) {
          throw ctx.error('CONFLICT', '「' + p.name + '」庫存不足，目前剩 ' + Number(p.stock) + ' 件');
        }
        return p;
      });

      // 3. 扣庫存、計算金額
      var subtotal = 0, now = ctx.nowText(), orderId = newOrderId();
      var items = lines.map(function (l, i) {
        var p = products[i];
        ctx.repo.update('products', 'id', p.id, { stock: Number(p.stock) - l.qty, updated_at: now });
        var amount = Number(p.price) * l.qty;
        subtotal += amount;
        return { order_id: orderId, product_id: p.id, name: p.name, unit: p.unit, price: Number(p.price), qty: l.qty, amount: amount };
      });
      var shipping = subtotal >= ctx.config.freeShipping ? 0 : ctx.config.shippingFee;

      // 4. 寫入訂單
      var order = {
        order_id: orderId, user_id: user ? user.id : '', customer_name: customer.name, phone: customer.phone,
        email: customer.email, address: customer.address, payment: payment, note: customer.note, status: S.PENDING,
        subtotal: subtotal, shipping: shipping, total: subtotal + shipping, request_id: requestId,
        history: JSON.stringify([{ status: S.PENDING, at: now, by: user ? user.name : '訪客', note: '訂單成立' }]),
        created_at: now, updated_at: now,
        chat_session: (meta && meta.chatSession) || ''    // AI 客服代下單時由系統注入，前端無法指定
      };
      items.forEach(function (it) { ctx.repo.insert('order_items', it); });
      ctx.repo.insert('orders', order);   // 最後寫入主檔：若中途失敗，不會出現沒有明細的訂單
      return { order: order, duplicated: false };
    });

    // 冪等命中時，只有原訂單本人（同一會員或同一支手機）才拿得到完整收件資料
    var full = !created.duplicated || ctx.ownsOrder(created.order, user, customer.phone);
    var view = ctx.orderView(created.order, { full: full });
    if (!created.duplicated) ctx.publish('order:created', { order: view });
    return { order: view, duplicated: created.duplicated };
  });

  /**
   * 未付款訂單逾時自動取消並回補庫存（GAS 每小時觸發器呼叫）。
   * created_at 是台北時間字串，可以直接和同格式的截止時間比大小。
   */
  ctx.expirePendingOrders = function (hours) {
    var cutoff = new Date(ctx.now().getTime() + 8 * 3600 * 1000 - hours * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    var expired = [];
    ctx.repo.list('orders').forEach(function (o) {
      if (o.status !== S.PENDING || String(o.created_at) >= cutoff) return;
      try {
        ctx.transitionOrder(o.order_id, S.CANCELLED, { type: 'system', name: '系統' }, '超過 ' + hours + ' 小時未付款，自動取消');
        expired.push(o.order_id);
      } catch (e) { if (ctx.deps.logError) ctx.deps.logError(e, { expire: o.order_id }); }
    });
    return expired;
  };

  ctx.route('myOrders', 'member', function (req, user) {
    var orders = ctx.repo.list('orders')
      .filter(function (o) { return o.user_id === user.id; })
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); })
      .slice(0, 20)
      .map(function (o) { return ctx.orderView(o, { full: true }); });
    return { orders: orders };
  });

  ctx.route('lookupOrder', 'public', function (req, user) {
    var phone = ctx.text(req.phone, '手機', { pattern: PHONE });
    var o = ctx.loadOwnedOrder(ctx.text(req.order_id, '訂單編號', { max: 30 }), null, phone);
    return { order: ctx.orderView(o, { full: !!(user && user.id === o.user_id) }) };
  });

  ctx.route('cancelOrder', 'public', function (req, user) {
    var o = ctx.loadOwnedOrder(req.order_id, user, req.phone);
    var actor = user && user.role === 'admin' && o.user_id !== user.id
      ? { type: 'admin', name: user.name }
      : { type: 'owner', name: user ? user.name : o.customer_name };
    var view = ctx.transitionOrder(o.order_id, S.CANCELLED, actor, ctx.text(req.reason, '原因', { optional: true, max: 100 }));
    // 訪客（以手機驗證）只回遮罩版，避免取消後反而看到完整地址電話
    var full = !!(user && (user.id === o.user_id || user.role === 'admin'));
    return { order: full ? view : ctx.orderView(ctx.find('orders', 'order_id', o.order_id)) };
  });
});
