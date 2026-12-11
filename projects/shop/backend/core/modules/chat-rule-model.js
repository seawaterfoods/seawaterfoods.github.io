/**
 * 規則式「模型」：介面和 LLM 一樣（輸入 OpenAI 格式 messages，可以回 tool_calls），
 * 所以 Demo 模式（瀏覽器裡沒有 API Key）也能跑完整的 ReAct 工具迴圈與 AI 追蹤；
 * Live 模式的 LLM 失敗時也用它降級。
 *
 * 能力有限：用關鍵字決定要呼叫哪個工具，再把工具結果套模板回答。不會代客下單（需要多輪收集資料）。
 * 多國語系：opt.lang === 'en' 時改用英文關鍵字與英文模板；示範商品的英文取自 ShopSeed.en。
 *
 * Java 對照：實作同一個 ChatModel 介面的 Stub / Fake，測試與降級時注入（Strategy 模式）
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var ORDER_ID = /SW\d{8}[0-9A-F]{4,8}/i;   // 舊訂單 4 位、新訂單 8 位
  var PHONE = /09\d{2}-?\d{3}-?\d{3}/;
  var HUMAN = /真人|客服人員|轉人工|找人|客訴|投訴|退貨|退款|破損|壞掉|不新鮮|指定.*到貨|週[一二三四五六日]到貨/;
  var MY_ORDERS = /我的訂單|訂單紀錄|我的單|我買過/;
  var RECOMMEND = /推薦|熱銷|有什麼|有哪些|商品|買什麼|送禮/;
  var FAQ_RULES = [
    [/運費|免運|宅配費/, 'F01'], [/付款|刷卡|信用卡|轉帳|匯款/, 'F02'], [/出貨|到貨|配送|幾天|多久/, 'F03'],
    [/保存|冷凍|解凍|退冰/, 'F04'], [/客服時間|上班|營業/, 'F06']
  ];
  var TIPS = {
    '待付款': '如果是信用卡，可以到「查訂單」完成付款；轉帳請於 3 天內完成。',
    '已付款': '我們會在 1～2 個工作天內出貨。',
    '已出貨': '冷凍宅配通常 1～2 天送達，請留意收件。',
    '已完成': '感謝您的購買！',
    '已取消': '有疑問可以輸入 /human 聯繫客服人員。'
  };

  // ---------- 英文 ----------
  var EN = {
    human: /\b(human|person|agent|real (person|people)|complain|complaint|refund|return|damaged|broken|not fresh|deliver(y)? (on|date))\b/i,
    myOrders: /\bmy orders?\b|order history/i,
    recommend: /recommend|best ?sell|popular|what do you (have|sell)|products?|gift|suggest/i,
    order: /\border\b|look ?up|track/i,
    hello: /^(hi|hello|hey)\b/i,
    faq: [[/shipping|delivery fee|postage/i, 'F01'], [/pay|card|transfer/i, 'F02'], [/ship|arrive|deliver|how long|how many days/i, 'F03'],
      [/store|keep|freez|thaw|defrost/i, 'F04'], [/hours|open|working time/i, 'F06']],
    // 英文關鍵字 → 資料表裡的中文關鍵字（search_products 比對中文品名、產地、分類）
    keywords: [[/shrimp|prawn/i, '蝦'], [/scallop/i, '干貝'], [/clam/i, '蛤蜊'], [/salmon/i, '鮭魚'], [/mackerel/i, '鯖魚'],
      [/milkfish/i, '虱目魚'], [/squid|calamari/i, '頭足類'], [/cuttlefish/i, '花枝'], [/roe|mullet/i, '烏魚子'],
      [/hot ?pot/i, '火鍋'], [/shellfish/i, '蝦蟹貝'], [/penghu/i, '澎湖'], [/norw/i, '挪威'], [/hokkaido|japan/i, '北海道'],
      [/keelung/i, '基隆'], [/fish/i, '魚類']],
    status: { '待付款': 'awaiting payment', '已付款': 'paid', '已出貨': 'shipped', '已完成': 'completed', '已取消': 'cancelled' },
    tips: {
      '待付款': 'For card payments, finish paying under "Find order"; bank transfers are due within 3 days.',
      '已付款': 'We ship within 1–2 business days.',
      '已出貨': 'Frozen delivery usually takes 1–2 days, so keep an eye out.',
      '已完成': 'Thanks for your order!',
      '已取消': 'Type /human if you have any questions.'
    }
  };
  function seedEn() { return (typeof ShopSeed !== 'undefined' && ShopSeed.en) || { products: {}, faq: {} }; }
  /** 示範商品轉英文（品名仍是原始中文才換，管理員改過就保留原文） */
  function enProduct(p) {
    var seed = typeof ShopSeed !== 'undefined' ? ShopSeed.products.filter(function (x) { return x.id === p.product_id || x.id === p.id; })[0] : null;
    var e = seed && seed.name === p.name && seedEn().products[seed.id];
    return e ? Object.assign({}, p, { name: e.name, unit: e.unit, origin: e.origin, description: e.description }) : p;
  }
  function enName(zh) {
    var seed = typeof ShopSeed !== 'undefined' ? ShopSeed.products.filter(function (x) { return x.name === zh; })[0] : null;
    return seed && seedEn().products[seed.id] ? seedEn().products[seed.id].name : zh;
  }

  function faq(id, lang) {
    if (lang === 'en' && seedEn().faq[id]) return seedEn().faq[id];
    var f = ctx.find('faq', 'id', id);
    return f ? f.answer : null;
  }

  function call(name, args) {
    return { message: { content: null, tool_calls: [{ id: 'call_' + ctx.randomHex(8), type: 'function',
      function: { name: name, arguments: JSON.stringify(args || {}) } }] } };
  }
  function say(text) { return { message: { content: text } }; }

  /** 在訊息中找最長的商品關鍵字（品名、品名後兩字、產地、分類） */
  function productKeyword(text) {
    var best = '';
    ctx.repo.list('products').filter(function (p) { return ctx.bool(p.active); }).forEach(function (p) {
      var name = p.name.replace(/（.*）/, '');
      [name, name.slice(-2), p.origin, p.category].forEach(function (k) {
        if (k && k.length >= 2 && text.indexOf(k) >= 0 && k.length > best.length) best = k;
      });
    });
    return best;
  }

  function decideEn(text) {
    if (EN.human.test(text)) return call('request_human', { reason: text.slice(0, 60) });
    var id = ORDER_ID.exec(text);
    if (id) {
      var phone = PHONE.exec(text);
      return call('lookup_order', phone ? { order_id: id[0].toUpperCase(), phone: phone[0].replace(/-/g, '') } : { order_id: id[0].toUpperCase() });
    }
    if (EN.myOrders.test(text)) return call('list_my_orders', {});
    for (var i = 0; i < EN.faq.length; i++) {
      if (EN.faq[i][0].test(text) && faq(EN.faq[i][1], 'en')) return say(faq(EN.faq[i][1], 'en'));
    }
    for (var k = 0; k < EN.keywords.length; k++) {
      if (EN.keywords[k][0].test(text)) return call('search_products', { keyword: EN.keywords[k][1] });
    }
    var kw = productKeyword(text);   // 客人在英文介面打中文品名
    if (kw) return call('search_products', { keyword: kw });
    if (EN.recommend.test(text)) return call('search_products', {});
    if (EN.order.test(text)) return say('Send me the order number and the mobile used for the order, e.g. "SW20260101ABCD 0912345678".');
    if (EN.hello.test(text)) return say('Hi! I can find products, check prices and stock, look up orders, and answer questions about shipping, payment, delivery and storage.');
    return say('I’m not sure about that one. Ask me about products, shipping, payment, delivery or storage, or type /human to reach a person.');
  }

  function decide(text, lang) {
    if (lang === 'en') return decideEn(text);
    if (HUMAN.test(text)) return call('request_human', { reason: text.slice(0, 60) });
    var id = ORDER_ID.exec(text);
    if (id) {
      var phone = PHONE.exec(text);
      return call('lookup_order', phone ? { order_id: id[0].toUpperCase(), phone: phone[0].replace(/-/g, '') } : { order_id: id[0].toUpperCase() });
    }
    if (MY_ORDERS.test(text)) return call('list_my_orders', {});
    for (var i = 0; i < FAQ_RULES.length; i++) {
      if (FAQ_RULES[i][0].test(text) && faq(FAQ_RULES[i][1])) return say(faq(FAQ_RULES[i][1]));
    }
    var kw = productKeyword(text);
    if (kw) return call('search_products', { keyword: kw });
    if (RECOMMEND.test(text) || /火鍋|烤肉|生魚片/.test(text)) return call('search_products', {});
    if (/訂單|查詢/.test(text)) return say('請告訴我訂單編號和下單手機，例如「SW20260101ABCD 0912345678」。');
    if (/你好|哈囉|嗨|^hi|hello/i.test(text)) return say('您好！我可以幫您找商品、查價格庫存、查訂單，也可以回答運費、付款、配送與保存的問題。');
    return say('這個問題我不太確定。您可以問我商品、運費、付款、配送或保存方式，或輸入 /human 轉接真人客服。');
  }

  function line(p) { return '・' + p.name + '（' + p.unit + '）NT$' + p.price + '，' + (p.in_stock ? '庫存 ' + p.stock : '缺貨中'); }

  function orderLine(o) {
    return o.order_id + '：' + o.status + '，' + o.items.map(function (i) { return i.name + '×' + i.qty; }).join('、') + '，合計 NT$' + o.total;
  }

  function lineEn(p) {
    p = enProduct(p);
    return '・' + p.name + ' (' + p.unit + ') NT$' + p.price + ', ' + (p.in_stock ? p.stock + ' in stock' : 'out of stock');
  }
  function orderLineEn(o) {
    return o.order_id + ': ' + (EN.status[o.status] || o.status) + ', ' +
      o.items.map(function (i) { return enName(i.name) + ' ×' + i.qty; }).join(', ') + ', total NT$' + o.total;
  }

  function composeEn(name, r, args) {
    if (!r.ok) return 'Sorry, I couldn’t do that: ' + r.error;
    switch (name) {
      case 'search_products': {
        if (!r.count) return 'I couldn’t find anything for that. Try another word, or ask me for recommendations.';
        if (r.count === 1) {
          var p = enProduct(r.products[0]);
          return p.name + ': ' + p.unit + ', NT$' + p.price + ', from ' + p.origin + '. ' + (p.in_stock ? p.stock + ' in stock.' : 'Out of stock right now.') + '\n' + p.description;
        }
        var list = r.products.slice().sort(function (a, b) { return (b.in_stock - a.in_stock) || (b.price - a.price); });
        if (!args.keyword) return 'Here are a few picks:\n' + list.filter(function (x) { return x.in_stock; }).slice(0, 3).map(lineEn).join('\n') + '\nAsk me about any of them.';
        return 'I found ' + r.count + ':\n' + list.slice(0, 5).map(lineEn).join('\n');
      }
      case 'get_product': return lineEn(r.product) + '\n' + enProduct(r.product).description;
      case 'lookup_order': return 'Order ' + orderLineEn(r.order) + '. ' + (EN.tips[r.order.status] || '');
      case 'list_my_orders':
        return r.count ? 'Orders in this conversation:\n' + r.orders.map(orderLineEn).join('\n') : ctx.chatMsg('noOrders', 'en');
      case 'cancel_order': return 'Order ' + r.order.order_id + ' is cancelled and the stock has been released.';
      case 'request_human': return 'I’ve passed you to a human agent. They reply Mon–Fri 10:00–18:00 (Taipei time). Keep leaving messages, or type /ai to come back to me.';
      case 'create_order': return 'Order ' + r.order.order_id + ' is placed. Total NT$' + r.order.total + '.';
      default: return 'Done.';
    }
  }

  function compose(name, r, args, lang) {
    if (lang === 'en') return composeEn(name, r, args);
    if (!r.ok) return r.error;
    switch (name) {
      case 'search_products': {
        if (!r.count) return '目前沒有找到「' + (args.keyword || '') + '」相關的商品，可以換個關鍵字，或問我推薦。';
        if (r.count === 1) {
          var p = r.products[0];
          return p.name + '：' + p.unit + '，NT$' + p.price + '，產地' + p.origin + '，' + (p.in_stock ? '目前庫存 ' + p.stock + ' 件。' : '目前缺貨中。') + '\n' + p.description;
        }
        var list = r.products.slice().sort(function (a, b) { return (b.in_stock - a.in_stock) || (b.price - a.price); });
        if (!args.keyword) return '推薦這幾樣：\n' + list.filter(function (x) { return x.in_stock; }).slice(0, 3).map(line).join('\n') + '\n想了解哪一項可以直接問我。';
        return '找到 ' + r.count + ' 項：\n' + list.slice(0, 5).map(line).join('\n');
      }
      case 'get_product': return line(r.product) + '\n' + r.product.description;
      case 'lookup_order': return '訂單 ' + orderLine(r.order) + '。' + (TIPS[r.order.status] || '');
      case 'list_my_orders':
        return r.count ? '這個對話中的訂單：\n' + r.orders.map(orderLine).join('\n')
          : '這個對話還沒有訂單。若是在網站下的單，請提供訂單編號與手機，我幫您查。';
      case 'cancel_order': return '訂單 ' + r.order.order_id + ' 已取消，庫存已釋出。';
      case 'request_human': return r.message + '。轉接期間您可以繼續留言，輸入 /ai 可切回 AI 客服。';
      case 'create_order': return '訂單 ' + r.order.order_id + ' 已成立，合計 NT$' + r.order.total + '。' + r.order.next_step;
      default: return '已處理。';
    }
  }

  ctx.ruleModel = {
    name: 'demo-rule-model',
    chat: function (messages, opt) {
      var last = messages[messages.length - 1];
      if (last.role === 'tool') {
        // 找到發出這批工具呼叫的 assistant 訊息，逐一套模板
        var i = messages.length - 1;
        while (i >= 0 && messages[i].role === 'tool') i--;
        var calls = (messages[i] && messages[i].tool_calls) || [];
        var texts = calls.map(function (c) {
          var res = messages.filter(function (m) { return m.role === 'tool' && m.tool_call_id === c.id; })[0];
          var args = {};
          try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) { /* 忽略 */ }
          return compose(c.function.name, res ? JSON.parse(res.content) : { ok: false, error: '沒有結果' }, args, opt && opt.lang);
        });
        return say(texts.join('\n'));
      }
      var text = String(last.content || '');
      var lang = opt && opt.lang;
      var r = decide(text, lang);
      if (!opt || !opt.tools) {   // 最後一輪不帶工具：只能回文字
        if (!r.message.tool_calls) return r;
        return say(lang === 'en' ? 'I need to look that up. Please try again later, or type /human to reach a person.'
          : '這個問題需要查詢資料，請稍後再試，或輸入 /human 轉接真人客服。');
      }
      return r;
    }
  };
});
