/**
 * 客服模組：AI 客服 + 真人接手
 *
 * 回覆順序：
 *   1. 指令：/human 轉真人、/ai 轉回 AI
 *   2. 真人模式：只記錄訊息，等管理員回覆
 *   3. 訊息含訂單編號＋手機：直接查資料庫回答（不交給 LLM，避免編造）
 *   4. LLM（GAS：NVIDIA build 免費模型）；失敗或沒有設定時 →
 *   5. 規則式回覆（Demo 模式使用）
 *
 * Java 對照：ChatService + Spring AI ChatClient、WebSocket/SSE 推播、
 *           resilience4j RateLimiter / CircuitBreaker
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var VISITOR = /^[A-Za-z0-9_-]{8,64}$/;
  var ORDER_ID = /SW\d{8}[0-9A-F]{4}/i;
  var PHONE = /09\d{2}-?\d{3}-?\d{3}/;
  var HUMAN_WORDS = /真人|客服人員|轉人工|找人/;
  var PER_MINUTE = 10;       // 每位訪客每分鐘訊息數
  var LLM_PER_DAY = 300;     // 全站每日 LLM 呼叫上限（免費額度保護）
  var HISTORY_TURNS = 8;

  ctx.onSeed(function (data) {
    // 一段待處理的真人對話，讓管理員登入後台就看得到
    var at = ctx.nowText();
    data.chat_sessions.push({ visitor_id: 'demo-visitor-0001', name: '示範訪客', channel: 'web', mode: 'human', unread: 2, updated_at: at });
    [
      ['user', 'user', '請問活凍草蝦可以指定週六到貨嗎？'],
      ['system', 'system', '已為您轉接真人客服，客服人員回覆前您可以繼續留言。'],
      ['user', 'user', '想買來中秋烤肉用，要 3 盒']
    ].forEach(function (m, i) {
      data.chat_messages.push({ id: 'C-SEED-' + i, visitor_id: 'demo-visitor-0001', role: m[0], source: m[1], content: m[2], created_at: at });
    });
  });

  // ---------- 資料存取 ----------
  function session(visitorId) { return ctx.find('chat_sessions', 'visitor_id', visitorId); }

  function messagesOf(visitorId) {
    return ctx.repo.list('chat_messages').filter(function (m) { return m.visitor_id === visitorId; });
  }

  function addMessage(visitorId, role, source, content) {
    var m = { id: 'C' + ctx.randomHex(12).toUpperCase(), visitor_id: visitorId, role: role, source: source, content: content, created_at: ctx.nowText() };
    ctx.repo.insert('chat_messages', m);
    return m;
  }

  function touch(visitorId, patch) {
    patch.updated_at = ctx.nowText();
    return ctx.repo.update('chat_sessions', 'visitor_id', visitorId, patch);
  }

  function msgView(m) { return { id: m.id, role: m.role, source: m.source, content: m.content, at: m.created_at }; }

  function notifyAgent(text) {
    var chatId = ctx.config.telegramAdminChat;
    if (chatId && ctx.deps.telegramSend) {
      try { ctx.deps.telegramSend(chatId, text); } catch (e) { if (ctx.deps.logError) ctx.deps.logError(e); }
    }
  }

  // ---------- 回覆來源 3：訂單查詢 ----------
  function orderAnswer(text) {
    var id = ORDER_ID.exec(text);
    if (!id) return null;
    var phone = PHONE.exec(text);
    if (!phone) return '查詢訂單需要訂單編號和下單手機，請把手機號碼一起傳給我，例如：「' + id[0].toUpperCase() + ' 0912345678」。';
    try {
      var o = ctx.orderView(ctx.loadOwnedOrder(id[0], null, phone[0].replace(/-/g, '')));
      var tips = {
        '待付款': o.payment === '轉帳' ? '請於 3 天內完成轉帳。' : '可以到「查訂單」完成信用卡付款。',
        '已付款': '我們會在 1～2 個工作天內出貨。',
        '已出貨': '冷凍宅配通常 1～2 天送達，請留意收件。',
        '已完成': '感謝您的購買！',
        '已取消': '如有疑問可以輸入 /human 聯繫客服人員。'
      };
      return '訂單 ' + o.order_id + ' 目前狀態是「' + o.status + '」，金額 NT$' + o.total + '。' + (tips[o.status] || '');
    } catch (e) {
      return '查不到這筆訂單，請確認訂單編號與下單手機是否正確。';
    }
  }

  // ---------- 回覆來源 4：LLM ----------
  function storeFacts() {
    var products = ctx.repo.list('products').filter(function (p) { return ctx.bool(p.active); }).map(function (p) {
      return '- ' + p.name + '（' + p.unit + '，產地' + p.origin + '）NT$' + p.price + '，' + (Number(p.stock) > 0 ? '庫存 ' + p.stock : '缺貨中');
    }).join('\n');
    return [
      '你是「' + ctx.config.storeName + '」的線上客服，這是一個技術示範用的海鮮電商網站，訂單不會真的出貨。',
      '請用繁體中文、口語、簡短（3 句以內）回答。只根據下面的資料回答；資料沒有的事情（例如指定到貨日、優惠、退換貨個案），請說明需要真人確認，並提示可以輸入 /human 轉接真人客服。',
      '不要編造商品、價格或訂單狀態。查詢訂單請顧客提供訂單編號與下單手機。',
      '',
      '【運費】冷凍宅配 NT$' + ctx.config.shippingFee + '，滿 NT$' + ctx.config.freeShipping + ' 免運。',
      '【付款】信用卡（線上付款）、銀行轉帳（3 天內）。',
      '【配送】付款後 1～2 個工作天出貨，冷凍宅配 1～2 天送達。',
      '【保存】收到後請立即冷凍，退冰後不建議再冷凍；生鮮商品如有損壞請於到貨 24 小時內拍照聯繫客服。',
      '【商品】',
      products
    ].join('\n');
  }

  function llmAnswer(visitorId) {
    if (!ctx.deps.llm) return null;
    if (ctx.deps.counter && ctx.deps.counter.incr('llm:day', 86400) > LLM_PER_DAY) return null;
    var history = messagesOf(visitorId)
      .filter(function (m) { return m.role === 'user' || m.role === 'ai' || m.role === 'agent'; })
      .slice(-HISTORY_TURNS)
      .map(function (m) { return { role: m.role === 'user' ? 'user' : 'assistant', content: m.content }; });
    try {
      var text = ctx.deps.llm([{ role: 'system', content: storeFacts() }].concat(history));
      text = String(text || '').trim();
      return text ? text.slice(0, 800) : null;
    } catch (e) {
      if (ctx.deps.logError) ctx.deps.logError(e, { where: 'llm' });
      return null;    // 降級為規則式回覆
    }
  }

  // ---------- 回覆來源 5：規則式 ----------
  function ruleAnswer(text) {
    var products = ctx.repo.list('products').filter(function (p) { return ctx.bool(p.active); });
    var hit = products.filter(function (p) { return text.indexOf(p.name.replace(/（.*）/, '')) >= 0; })[0];
    if (!hit) {
      hit = products.filter(function (p) {
        var key = p.name.replace(/（.*）/, '').slice(-2);   // 「草蝦」「干貝」「透抽」
        return key.length === 2 && text.indexOf(key) >= 0;
      })[0];
    }
    if (hit) {
      return hit.emoji + ' ' + hit.name + '：' + hit.unit + '，NT$' + hit.price + '，產地' + hit.origin + '，' +
        (Number(hit.stock) > 0 ? '目前庫存 ' + hit.stock + ' 件。' : '目前缺貨中。') + (hit.description ? '\n' + hit.description : '');
    }
    var rules = [
      [/運費|免運|宅配費/, '冷凍宅配運費 NT$' + ctx.config.shippingFee + '，訂單滿 NT$' + ctx.config.freeShipping + ' 免運。'],
      [/付款|刷卡|信用卡|轉帳|匯款/, '可以用信用卡線上付款，或銀行轉帳（請於 3 天內完成）。這是示範網站，信用卡請用測試卡號 4242 4242 4242 4242。'],
      [/出貨|到貨|配送|幾天|多久/, '付款後 1～2 個工作天出貨，冷凍宅配 1～2 天送達。需要指定到貨日請輸入 /human 由客服人員確認。'],
      [/退貨|退款|退換|壞掉|破損|不新鮮/, '生鮮商品如有損壞，請在到貨 24 小時內拍照，輸入 /human 聯繫客服人員處理。'],
      [/保存|冷凍|解凍|退冰/, '收到後請立即放冷凍庫。解凍建議前一晚移到冷藏室慢慢退冰，退冰後不建議再冷凍。'],
      [/推薦|熱銷|好吃|送禮|烤肉/, '推薦：' + products.slice().sort(function (a, b) { return Number(b.price) - Number(a.price); }).slice(0, 3)
        .map(function (p) { return p.emoji + p.name + ' NT$' + p.price; }).join('、') + '。也可以直接問我某項商品。'],
      [/訂單|查詢/, '請告訴我訂單編號和下單手機，例如「SW20260101ABCD 0912345678」，或使用右上角「🔎 查訂單」。'],
      [/你好|哈囉|嗨|hi|hello/i, '您好！我可以回答運費、付款、配送、保存方式、商品價格與庫存，也可以幫您查訂單。']
    ];
    for (var i = 0; i < rules.length; i++) if (rules[i][0].test(text)) return rules[i][1];
    return '這個問題我不太確定。您可以問我運費、付款、配送、保存方式或某項商品，或輸入 /human 轉接真人客服。';
  }

  // ---------- API ----------
  function checkVisitor(visitorId, meta) {
    var id = ctx.text(visitorId, '訪客代碼', { pattern: VISITOR });
    // tg_ 開頭保留給 Telegram，只有伺服器端（meta.trusted）可以使用
    if (/^tg_/.test(id) && !meta.trusted) throw ctx.error('FORBIDDEN', '保留的訪客代碼');
    return id;
  }

  ctx.route('chat', 'public', function (req, user, meta) {
    var visitorId = checkVisitor(req.visitorId, meta);
    var text = ctx.text(req.message, '訊息', { max: 500 });

    var dc = ctx.deps.counter;
    if (dc && dc.incr('chat:' + visitorId, 60) > PER_MINUTE) throw ctx.error('TOO_MANY_REQUESTS', '訊息太頻繁，請稍後再試');

    var s = session(visitorId);
    if (!s) {
      s = { visitor_id: visitorId, name: user ? user.name : String(req.name || '訪客').slice(0, 20), channel: meta.channel || 'web', mode: 'ai', unread: 0, updated_at: ctx.nowText() };
      ctx.repo.insert('chat_sessions', s);
    }

    var out = [addMessage(visitorId, 'user', 'user', text)];
    var cmd = text.trim().toLowerCase();

    if (cmd === '/ai') {
      touch(visitorId, { mode: 'ai' });
      out.push(addMessage(visitorId, 'system', 'system', '已切換回 AI 客服。'));
      return { mode: 'ai', messages: out.map(msgView) };
    }

    if (cmd === '/human' || (s.mode === 'ai' && HUMAN_WORDS.test(text))) {
      touch(visitorId, { mode: 'human', unread: Number(s.unread || 0) + 1 });
      out.push(addMessage(visitorId, 'system', 'system', '已為您轉接真人客服，客服人員回覆前您可以繼續留言。輸入 /ai 可以切換回 AI 客服。'));
      ctx.publish('chat:handoff', { visitorId: visitorId, name: s.name, text: text });
      notifyAgent('🙋 ' + s.name + ' 要求真人客服：' + text);
      return { mode: 'human', messages: out.map(msgView) };
    }

    if (s.mode === 'human') {
      touch(visitorId, { unread: Number(s.unread || 0) + 1 });
      notifyAgent('💬 ' + s.name + '：' + text);
      return { mode: 'human', messages: out.map(msgView) };
    }

    var source = 'order', answer = orderAnswer(text);
    if (!answer) { source = 'llm'; answer = llmAnswer(visitorId); }
    if (!answer) { source = 'rules'; answer = ruleAnswer(text); }
    out.push(addMessage(visitorId, 'ai', source, answer));
    touch(visitorId, {});
    return { mode: 'ai', messages: out.map(msgView) };
  });

  /** 輪詢新訊息。訪客代碼是瀏覽器產生的隨機值，等同這段對話的通行碼 */
  ctx.route('chatHistory', 'public', function (req, user, meta) {
    var visitorId = checkVisitor(req.visitorId, meta);
    var s = session(visitorId);
    var all = messagesOf(visitorId);
    if (req.after) {
      var idx = -1;
      all.forEach(function (m, i) { if (m.id === req.after) idx = i; });
      all = all.slice(idx + 1);
    }
    return { mode: s ? s.mode : 'ai', messages: all.slice(-50).map(msgView) };
  });

  // ---------- 後台 ----------
  ctx.route('adminChatSessions', 'admin', function () {
    var msgs = ctx.repo.list('chat_messages');
    var sessions = ctx.repo.list('chat_sessions')
      .sort(function (a, b) { return String(b.updated_at).localeCompare(String(a.updated_at)); })
      .slice(0, 50)
      .map(function (s) {
        var last = null;
        msgs.forEach(function (m) { if (m.visitor_id === s.visitor_id) last = m; });
        return { visitorId: s.visitor_id, name: s.name, channel: s.channel, mode: s.mode, unread: Number(s.unread || 0),
          updated_at: s.updated_at, last: last ? last.content.slice(0, 40) : '' };
      });
    return { sessions: sessions };
  });

  ctx.route('adminChatMessages', 'admin', function (req) {
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    var s = session(visitorId);
    if (!s) throw ctx.error('NOT_FOUND', '查無此對話');
    if (Number(s.unread)) touch(visitorId, { unread: 0 });
    return { session: { visitorId: s.visitor_id, name: s.name, channel: s.channel, mode: s.mode }, messages: messagesOf(visitorId).slice(-100).map(msgView) };
  });

  ctx.route('adminChatReply', 'admin', function (req, user) {
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    var text = ctx.text(req.message, '訊息', { max: 1000 });
    var s = session(visitorId);
    if (!s) throw ctx.error('NOT_FOUND', '查無此對話');
    touch(visitorId, { mode: 'human', unread: 0 });       // 管理員回覆 = 接手對話
    var m = addMessage(visitorId, 'agent', user.name, text);
    if (s.channel === 'telegram' && ctx.deps.telegramSend) {
      try { ctx.deps.telegramSend(visitorId.replace(/^tg_/, ''), '👩‍💼 客服：' + text); }
      catch (e) { if (ctx.deps.logError) ctx.deps.logError(e); }
    }
    return { message: msgView(m) };
  });

  ctx.route('adminChatRelease', 'admin', function (req) {
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    if (!session(visitorId)) throw ctx.error('NOT_FOUND', '查無此對話');
    touch(visitorId, { mode: 'ai', unread: 0 });
    var m = addMessage(visitorId, 'system', 'system', '客服人員已結束對話，接下來由 AI 客服為您服務。');
    var s = session(visitorId);
    if (s.channel === 'telegram' && ctx.deps.telegramSend) {
      try { ctx.deps.telegramSend(visitorId.replace(/^tg_/, ''), m.content); } catch (e) { /* 忽略 */ }
    }
    return { message: msgView(m) };
  });
});
