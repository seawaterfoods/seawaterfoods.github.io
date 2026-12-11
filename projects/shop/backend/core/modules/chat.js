/**
 * 客服模組：AI 客服（ReAct 工具迴圈）＋ 真人接手 ＋ AI 追蹤
 *
 * 設計參考 linyork/customer-service（ChatBot.gs / Prompt.gs / AiTrace.gs / Conversation.gs）：
 *   1. 斜線指令（/start /orders /human /ai）直接處理，不花 LLM 額度
 *   2. 真人模式：只記錄並通知店家，AI 不回
 *   3. AI 模式：ReAct 迴圈「模型 → 工具 → 模型 …」，最多 5 輪，最後一輪不帶工具逼它收斂成文字
 *      - 商品不放進 prompt（庫存會變），一律用工具查；FAQ 整份放進 prompt
 *      - 工具拿到的身分由系統注入，模型無法冒用
 *   4. 每次 AI 回覆都寫一筆 ai_traces：模型看到什麼、每輪用哪個模型／耗時／token、叫了哪些工具與結果
 *   5. Live 模式用 NVIDIA LLM；沒有設定或失敗時，改用規則式模型跑同一個迴圈（降級）
 *
 * Java 對照：ChatService + Spring AI ChatClient（.tools(...)）、ChatMemory、Micrometer Observation / Tracing
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var VISITOR = /^[A-Za-z0-9_-]{8,64}$/;
  var RATE_WINDOW_SEC = 600, RATE_MAX = 20;   // 每位客人 10 分鐘 20 則
  var LLM_PER_DAY = 300;                      // 全站每日 LLM 回覆上限（免費額度保護）
  var HISTORY_TURNS = 8;
  var MAX_TURNS = 5;
  var TURN_RESERVE_MS = 30000;                // GAS 單次執行上限 6 分鐘，剩不到 30 秒就不再開新一輪
  var MAX_STEPS_CHARS = 45000;                // Sheets 單一儲存格上限 50,000 字
  var SERVICE_HOURS = { zh: '週一至週五 10:00–18:00', en: 'Mon–Fri 10:00–18:00 (Taipei time)' };

  // ---------- 多國語系：固定訊息依客人語言 ----------
  var MSG = {
    fallback: {
      zh: '不好意思，系統忙碌中，請稍後再試一次 🙏 或輸入 /human 轉接真人客服。',
      en: 'Sorry, the system is busy. Please try again in a moment 🙏 or type /human to reach a person.' },
    handoff: {
      zh: '已為您轉接真人客服 🙋 客服人員會在服務時間（{hours}）盡快回覆，期間可以繼續留言。\n想改回 AI 客服請輸入 /ai',
      en: 'You’re now connected to a human agent 🙋 They’ll reply during business hours ({hours}). Feel free to keep leaving messages.\nType /ai to switch back to the AI agent.' },
    backToAi: { zh: '已切換回 AI 客服小海，有什麼可以幫您的嗎？', en: 'You’re back with Xiaohai, the AI agent. How can I help?' },
    released: { zh: '客服人員已結束對話，接下來由 AI 客服為您服務。', en: 'The agent has ended the conversation. The AI agent will take it from here.' },
    noOrders: {
      zh: '這個對話還沒有訂單。若是在網站下的單，請提供訂單編號與手機，我幫您查。',
      en: 'There are no orders in this conversation yet. If you ordered on the website, send me the order number and your mobile and I’ll look it up.' }
  };
  function msg(key, lang, vars) {
    var s = MSG[key][lang === 'en' ? 'en' : 'zh'];
    return vars ? s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k]; }) : s;
  }
  ctx.chatMsg = msg;

  /**
   * 判斷要用哪種語言回覆：有中文字就是中文；沒有中文時，網站依介面語言（req.lang），
   * Telegram 沒有介面語言，看到英文字母就當英文。指令（/human…）本身不算，沿用上一則的語言。
   */
  function detectLang(text, uiLang) {
    if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
    if (uiLang === 'en' || uiLang === 'zh') return uiLang;
    return /[A-Za-z]{2,}/.test(text) ? 'en' : 'zh';
  }
  function lastLang(visitorId, uiLang) {
    var msgs = messagesOf(visitorId).filter(function (m) { return m.role === 'user' && !/^\//.test(m.content); });
    var last = msgs[msgs.length - 1];
    return last ? detectLang(last.content, uiLang) : (uiLang === 'en' ? 'en' : 'zh');
  }

  ctx.onSeed(function (data) {
    data.faq = ShopSeed.faq.map(function (f) { return { id: f.id, question: f.question, answer: f.answer }; });
    // 一段待處理的真人對話，讓管理員登入後台就看得到
    var at = ctx.nowText();
    data.chat_sessions.push({ visitor_id: 'demo-visitor-0001', name: '示範訪客', channel: 'web', mode: 'human', unread: 2, updated_at: at });
    [
      ['user', 'user', '請問活凍草蝦可以指定週六到貨嗎？'],
      ['system', 'system', '已為您轉接真人客服，客服人員會在服務時間（' + SERVICE_HOURS.zh + '）回覆。'],
      ['user', 'user', '想買來中秋烤肉用，要 3 盒']
    ].forEach(function (m, i) {
      data.chat_messages.push({ id: 'C-SEED-' + i, visitor_id: 'demo-visitor-0001', role: m[0], source: m[1], content: m[2], trace_id: '', created_at: at });
    });
  });

  // ---------- 對話資料 ----------
  function session(visitorId) { return ctx.find('chat_sessions', 'visitor_id', visitorId); }
  function messagesOf(visitorId) {
    return ctx.repo.list('chat_messages').filter(function (m) { return m.visitor_id === visitorId; });
  }
  function addMessage(visitorId, role, source, content, traceId) {
    var m = { id: 'C' + ctx.randomHex(12).toUpperCase(), visitor_id: visitorId, role: role, source: source,
      content: content, trace_id: traceId || '', created_at: ctx.nowText() };
    ctx.repo.insert('chat_messages', m);
    return m;
  }
  function touch(visitorId, patch) {
    patch.updated_at = ctx.nowText();
    return ctx.repo.update('chat_sessions', 'visitor_id', visitorId, patch);
  }
  function msgView(m, forAdmin) {
    var v = { id: m.id, role: m.role, source: m.source, content: m.content, at: m.created_at };
    if (forAdmin && m.trace_id) v.trace_id = m.trace_id;
    return v;
  }

  // ---------- 通知店家 ----------
  function notifyAgent(text, visitorId) {
    var chatId = ctx.config.telegramAdminChat;
    if (!chatId || !ctx.deps.telegramSend) return;
    if (visitorId === 'tg_' + chatId) return;          // 店家自己在測試：不要把自己的話再通知自己
    try { ctx.deps.telegramSend(chatId, '【店家通知】' + text); }
    catch (e) { if (ctx.deps.logError) ctx.deps.logError(e); }
  }

  /** 轉真人（/human 指令與 request_human 工具共用） */
  ctx.chatHandoff = function (visitorId, reason) {
    var s = session(visitorId);
    if (!s) return;
    touch(visitorId, { mode: 'human', unread: Number(s.unread || 0) + 1 });
    ctx.publish('chat:handoff', { visitorId: visitorId, name: s.name, reason: reason });
    notifyAgent('🙋 客人要求真人客服\n客人：' + s.name + '\n原因：' + reason, visitorId);
  };

  // ---------- Prompt ----------
  ctx.chatSystemPrompt = function (channel, lang) {
    var faq = ctx.repo.list('faq').map(function (f) { return 'Q：' + f.question + '\nA：' + f.answer; });
    return [
      '你是「' + ctx.config.storeName + '」的線上 AI 客服「小海」。今天是 ' + ctx.nowText().slice(0, 10) + '。',
      '這是技術示範用的海鮮電商網站，訂單不會實際出貨或收款。',
      '',
      '[任務]',
      '協助客人：找商品與推薦、查價格與庫存、下單、查詢與取消訂單、回答購物問題；處理不了的轉真人客服。',
      '',
      '[規則]',
      lang === 'en'
        ? '1. 這位客人使用英文：一律用自然的英文回覆（工具結果是中文，請翻成英文，品名可用英文意譯），語氣親切、精簡，每次回覆盡量不超過 100 words。'
        : '1. 用客人使用的語言回覆：中文一律用繁體中文，英文就用英文；語氣親切、精簡，每次回覆盡量不超過 150 字。',
      '2. 商品的價格、庫存、規格只能來自工具結果，不可自己編造。不在商品清單上的就說沒有。',
      '3. 訂單狀態只能來自工具結果。工具回 ok=false 時照實告訴客人原因，不可假裝成功。',
      '4. 下單流程：確認商品與數量 → 收集收件人姓名、手機、地址、付款方式（信用卡／轉帳）→',
      '   列出完整摘要（品名、數量、小計、運費、總額、收件資料、付款方式）請客人確認 →',
      '   客人明確說「確認／好／OK」後才呼叫 create_order。商品編號只能取自本輪的工具結果。',
      '5. 運費：滿 NT$' + ctx.config.freeShipping + ' 免運，未滿 NT$' + ctx.config.shippingFee + '。',
      '6. 客人要求真人、情緒不滿、退換貨爭議、指定到貨日，或問題超出範圍時，呼叫 request_human。',
      '7. 只回答與本店購物相關的問題；其他話題禮貌帶回本店服務。',
      '8. 取消訂單一定要客人明確同意。',
      '9. 不要使用 Markdown 語法（不要 **、#、表格），用純文字與換行排版。',
      channel === 'telegram'
        ? '10. 客人正在 Telegram 上，可以直接在對話中幫他下單。'
        : '10. 客人正在網站的對話框裡，也可以引導他直接把商品加入購物車結帳。',
      '',
      '[常見問題]',
      faq.length ? faq.join('\n') : '（無）'
    ].join('\n');
  };

  /** 給模型的歷史：user / ai / agent，真人客服以 assistant 身分出現並加註 */
  function historyForLLM(visitorId) {
    return messagesOf(visitorId)
      .filter(function (m) { return m.role === 'user' || m.role === 'ai' || m.role === 'agent'; })
      .slice(-HISTORY_TURNS)
      .map(function (m) {
        return { role: m.role === 'user' ? 'user' : 'assistant', content: m.role === 'agent' ? '（真人客服）' + m.content : m.content };
      });
  }

  // ---------- AI 追蹤 ----------
  function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…（截斷）' : s; }

  function startTrace(tctx, text) {
    return { trace_id: 'T' + ctx.randomHex(12).toUpperCase(), visitor_id: tctx.visitorId, channel: tctx.channel,
      user_text: text, started: Date.now(), steps: [], llmCalls: 0, tokensIn: 0, tokensOut: 0, tools: [], models: [] };
  }

  function traceLlm(trace, turn, withTools, attempts, res, ms) {
    trace.llmCalls++;
    var step = { type: 'llm', turn: turn, with_tools: withTools, ms: ms, attempts: attempts };
    if (res) {
      var u = res.usage || {};
      trace.tokensIn += Number(u.prompt_tokens || 0);
      trace.tokensOut += Number(u.completion_tokens || 0);
      if (trace.models.indexOf(res.model) < 0) trace.models.push(res.model);
      step.model = res.model;
      step.usage = res.usage || null;
      step.content = clip(res.message.content || '', 2000);
      step.tool_calls = (res.message.tool_calls || []).map(function (c) {
        return { name: c.function && c.function.name, args: clip(c.function && c.function.arguments, 1000) };
      });
    } else {
      step.failed = true;
    }
    trace.steps.push(step);
  }

  function finishTrace(trace, reply, status) {
    trace.steps.push({ type: 'output', status: status, reply: clip(reply, 3000) });
    var steps = JSON.stringify(trace.steps);
    if (steps.length > MAX_STEPS_CHARS) {
      steps = JSON.stringify(trace.steps.map(function (s) {
        var c = JSON.parse(JSON.stringify(s));
        if (c.result) c.result = clip(c.result, 400);
        if (c.history) c.history = c.history.map(function (m) { return { role: m.role, content: clip(m.content, 80) }; });
        return c;
      })).slice(0, MAX_STEPS_CHARS);
    }
    try {   // 追蹤紀錄不能影響客服：寫入失敗只記錄錯誤
      ctx.repo.insert('ai_traces', {
        trace_id: trace.trace_id, visitor_id: trace.visitor_id, channel: trace.channel,
        user_text: clip(trace.user_text, 1000), reply: clip(reply, 3000), status: status,
        llm_calls: trace.llmCalls, tools_used: trace.tools.join(','), total_ms: Date.now() - trace.started,
        tokens_in: trace.tokensIn, tokens_out: trace.tokensOut, model: trace.models.join(','),
        steps: steps, created_at: ctx.nowText()
      });
    } catch (e) { if (ctx.deps.logError) ctx.deps.logError(e, { where: 'ai_traces' }); }
    return trace.trace_id;
  }

  // ---------- ReAct 迴圈 ----------
  var llmModel = {
    name: 'llm',
    chat: function (messages, opt) { return ctx.deps.llm(messages, opt); }
  };

  /** 統一模型回應格式：允許 deps.llm 直接回字串 */
  function normalize(res, model) {
    if (res === null || res === undefined) return null;
    if (typeof res === 'string') res = { message: { content: res } };
    if (!res.message) return null;
    res.model = res.model || model.name;
    return res;
  }

  function cleanText(s) {
    return String(s || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/^#{1,6}\s*/gm, '')
      .trim();
  }

  function runReAct(model, messages, tctx, trace) {
    var defs = ctx.chatTools.definitions();
    for (var turn = 1; turn <= MAX_TURNS; turn++) {
      if (ctx.deps.timeLeftMs && ctx.deps.timeLeftMs() < TURN_RESERVE_MS) {
        trace.steps.push({ type: 'note', text: '執行時間預算不足，第 ' + turn + ' 輪前停止' });
        return null;
      }
      var isLast = turn === MAX_TURNS;
      var attempts = [];
      var t0 = Date.now();
      var res;
      try {
        res = normalize(model.chat(messages, { tools: isLast ? null : defs, trace: attempts, lang: tctx.lang }), model);
      } catch (e) {
        attempts.push({ ok: false, reason: String(e && e.message || e).slice(0, 200) });
        res = null;
      }
      traceLlm(trace, turn, !isLast, attempts, res, Date.now() - t0);
      if (!res) return null;

      var calls = res.message.tool_calls || [];
      if (!calls.length) {
        var out = cleanText(res.message.content);
        return out || null;
      }
      messages.push({ role: 'assistant', content: res.message.content || null, tool_calls: calls });
      calls.forEach(function (c) {
        var name = c.function && c.function.name;
        var args = {};
        try { args = JSON.parse((c.function && c.function.arguments) || '{}') || {}; } catch (e) { args = {}; }
        var t1 = Date.now();
        var result = ctx.chatTools.execute(name, args, tctx);
        trace.tools.push(name);
        trace.steps.push({ type: 'tool', name: name, args: args, ok: !!result.ok, ms: Date.now() - t1, result: clip(JSON.stringify(result), 3000) });
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result) });
      });
    }
    return null;
  }

  /** 產生 AI 回覆並留下追蹤紀錄 */
  function aiReply(visitorId, text, tctx) {
    var trace = startTrace(tctx, text);
    var history = historyForLLM(visitorId);
    var last = history[history.length - 1];
    if (last && last.role === 'user' && last.content === text) history.pop();   // 這則已寫入，不要重複
    var system = ctx.chatSystemPrompt(tctx.channel, tctx.lang);
    var base = [{ role: 'system', content: system }].concat(history).concat([{ role: 'user', content: text }]);
    trace.steps.push({ type: 'input', system_prompt_chars: system.length,
      history: history.map(function (m) { return { role: m.role, content: clip(m.content, 300) }; }),
      tools: ctx.chatTools.definitions().map(function (t) { return t.function.name; }) });

    var useLlm = !!ctx.deps.llm;
    if (useLlm && ctx.deps.counter && ctx.deps.counter.incr('llm:day', 86400) > LLM_PER_DAY) {
      useLlm = false;
      trace.steps.push({ type: 'note', text: '已達今日 LLM 上限，改用規則式模型' });
    }

    var source = useLlm ? 'llm' : 'rules', status = 'ok';
    var out = runReAct(useLlm ? llmModel : ctx.ruleModel, base.slice(), tctx, trace);
    if (!out && useLlm) {
      trace.steps.push({ type: 'note', text: 'LLM 沒有產生回覆，降級為規則式模型' });
      source = 'rules'; status = 'degraded';
      out = runReAct(ctx.ruleModel, base.slice(), tctx, trace);
    }
    if (!out) { out = msg('fallback', tctx.lang); status = 'fallback'; }
    return { text: out, source: source, traceId: finishTrace(trace, out, status) };
  }

  // ---------- 指令 ----------
  function command(visitorId, text, tctx) {
    var cmd = text.trim().split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    switch (cmd) {
      case '/start':
        if (tctx.lang === 'en') {
          return 'Hi, welcome to Seawater Market 🦐\nI’m Xiaohai, the AI agent. I can:\n・find products, recommend, check prices and stock\n・' +
            (tctx.channel === 'telegram' ? 'place an order right here\n・' : '') + 'look up or cancel orders\n\nJust type your question! Type /human to talk to a person.';
        }
        return '您好，歡迎光臨' + ctx.config.storeName + ' 🦐\n我是 AI 客服小海，可以幫您：\n・找商品、推薦、查價格庫存\n・' +
          (tctx.channel === 'telegram' ? '直接在這裡下單\n・' : '') + '查詢或取消訂單\n\n直接打字問我就可以囉！需要真人請輸入 /human';
      case '/orders': {
        var r = ctx.chatTools.execute('list_my_orders', {}, tctx);
        return r.count ? r.orders.map(function (o) { return o.order_id + '：' + o.status + '，NT$' + o.total; }).join('\n')
          : msg('noOrders', tctx.lang);
      }
      case '/human':
        ctx.chatHandoff(visitorId, '客人輸入 /human');
        return msg('handoff', tctx.lang, { hours: SERVICE_HOURS[tctx.lang === 'en' ? 'en' : 'zh'] });
      case '/ai':
        touch(visitorId, { mode: 'ai' });
        return msg('backToAi', tctx.lang);
      default:
        return null;
    }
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
    if (dc && dc.incr('chat:' + visitorId, RATE_WINDOW_SEC) > RATE_MAX) throw ctx.error('TOO_MANY_REQUESTS', '訊息有點多，請稍等幾分鐘再試 🙏');

    var name = user ? user.name : String(req.name || '訪客').slice(0, 20);
    var s = session(visitorId);
    if (!s) {
      s = { visitor_id: visitorId, name: name, channel: meta.channel || 'web', mode: 'ai', unread: 0, updated_at: ctx.nowText() };
      ctx.repo.insert('chat_sessions', s);
    } else if (name !== '訪客' && name !== s.name) {
      touch(visitorId, { name: name });
    }
    var uiLang = req.lang === 'en' || req.lang === 'zh' ? req.lang : null;
    var lang = /^\//.test(text) ? lastLang(visitorId, uiLang) : detectLang(text, uiLang);
    var tctx = { visitorId: visitorId, user: user, channel: s.channel, displayName: name, lang: lang };

    var out = [addMessage(visitorId, 'user', 'user', text)];
    var cmdReply = command(visitorId, text, tctx);
    if (cmdReply !== null) {
      out.push(addMessage(visitorId, 'system', 'system', cmdReply));
      return { mode: session(visitorId).mode, messages: out.map(function (m) { return msgView(m); }) };
    }

    if (s.mode === 'human') {
      touch(visitorId, { unread: Number(s.unread || 0) + 1 });
      notifyAgent('💬 ' + s.name + '：' + text, visitorId);
      return { mode: 'human', messages: out.map(function (m) { return msgView(m); }) };
    }

    var r = aiReply(visitorId, text, tctx);
    out.push(addMessage(visitorId, 'ai', r.source, r.text, r.traceId));
    touch(visitorId, {});
    return { mode: session(visitorId).mode, messages: out.map(function (m) { return msgView(m); }) };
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
    return { mode: s ? s.mode : 'ai', messages: all.slice(-50).map(function (m) { return msgView(m); }) };
  });

  // ---------- 後台：對話 ----------
  ctx.route('adminChatSessions', 'admin', function (req, user) {
    var full = ctx.isFullAdmin(user);
    var msgs = ctx.repo.list('chat_messages');
    var sessions = ctx.repo.list('chat_sessions')
      .sort(function (a, b) { return String(b.updated_at).localeCompare(String(a.updated_at)); })
      .slice(0, 50)
      .map(function (s) {
        var last = null;
        msgs.forEach(function (m) { if (m.visitor_id === s.visitor_id && m.role !== 'system') last = m; });
        return { visitorId: s.visitor_id, name: full ? s.name : ctx.maskName(s.name), channel: s.channel, mode: s.mode, unread: Number(s.unread || 0),
          updated_at: s.updated_at, last: last ? (full ? last.content : ctx.redactText(last.content)).slice(0, 40) : '' };
      });
    return { sessions: sessions };
  });

  ctx.route('adminChatMessages', 'admin', function (req, user) {
    var full = ctx.isFullAdmin(user);
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    var s = session(visitorId);
    if (!s) throw ctx.error('NOT_FOUND', '查無此對話');
    if (full && Number(s.unread)) touch(visitorId, { unread: 0 });   // 唯讀不改資料（連未讀數也不動）
    return { session: { visitorId: s.visitor_id, name: full ? s.name : ctx.maskName(s.name), channel: s.channel, mode: s.mode },
      messages: messagesOf(visitorId).slice(-100).map(function (m) {
        var v = msgView(m, true);
        if (!full) v.content = ctx.redactText(v.content);   // 客人可能在對話裡打出手機、Email
        return v;
      }) };
  });

  /**
   * 客服回覆預設不轉發到 Telegram（config.telegramAgentReply 才開）：
   * 避免任何拿到後台的人用店家的 Bot 對真實使用者發訊息。Telegram 客人可以回網頁看回覆。
   */
  function sendToChannel(s, text) {
    if (s.channel === 'telegram' && ctx.deps.telegramSend && ctx.config.telegramAgentReply) {
      try { ctx.deps.telegramSend(s.visitor_id.replace(/^tg_/, ''), text); }
      catch (e) { if (ctx.deps.logError) ctx.deps.logError(e); }
    }
  }

  ctx.route('adminChatReply', 'admin-write', function (req, user) {
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    var text = ctx.text(req.message, '訊息', { max: 1000 });
    var s = session(visitorId);
    if (!s) throw ctx.error('NOT_FOUND', '查無此對話');
    touch(visitorId, { mode: 'human', unread: 0 });       // 管理員回覆 = 接手對話
    var m = addMessage(visitorId, 'agent', user.name, text);
    sendToChannel(s, '👩‍💼 客服：' + text);
    return { message: msgView(m, true) };
  });

  ctx.route('adminChatRelease', 'admin-write', function (req) {
    var visitorId = ctx.text(req.visitorId, '訪客代碼', { pattern: VISITOR });
    var s = session(visitorId);
    if (!s) throw ctx.error('NOT_FOUND', '查無此對話');
    touch(visitorId, { mode: 'ai', unread: 0 });
    var m = addMessage(visitorId, 'system', 'system', msg('released', lastLang(visitorId)));
    sendToChannel(s, m.content);
    return { message: msgView(m, true) };
  });

  // ---------- 後台：AI 追蹤 ----------
  function traceSummary(r, full) {
    var red = full ? function (x) { return x; } : ctx.redactText;
    return { trace_id: r.trace_id, visitor_id: r.visitor_id, channel: r.channel, user_text: red(r.user_text), reply: red(r.reply),
      status: r.status, llm_calls: Number(r.llm_calls) || 0, tools_used: String(r.tools_used || '').split(',').filter(Boolean),
      total_ms: Number(r.total_ms) || 0, tokens_in: Number(r.tokens_in) || 0, tokens_out: Number(r.tokens_out) || 0,
      model: r.model, created_at: r.created_at };
  }

  ctx.route('adminTraces', 'admin', function (req, user) {
    var full = ctx.isFullAdmin(user);
    var rows = ctx.repo.list('ai_traces');
    if (req.visitorId) rows = rows.filter(function (r) { return r.visitor_id === req.visitorId; });
    return { traces: rows.slice(-60).reverse().map(function (r) { return traceSummary(r, full); }) };
  });

  /** 唯讀：追蹤步驟裡工具參數的收件資料整欄遮罩，其餘字串再遮手機與 Email */
  var PII_KEYS = { phone: 1, address: 1, email: 1, customer_name: 1 };
  function redactDeep(v, key) {
    if (PII_KEYS[key] && v !== '' && v != null && typeof v !== 'object') return '●●●';
    if (typeof v === 'string') {
      // 工具參數與回傳值是 JSON 字串：解析後逐欄遮罩
      if (/^\s*[{\[]/.test(v)) { try { return JSON.stringify(redactDeep(JSON.parse(v))); } catch (e) { /* 不是 JSON */ } }
      return ctx.redactText(v);
    }
    if (Array.isArray(v)) return v.map(function (x) { return redactDeep(x); });
    if (v && typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) { o[k] = redactDeep(v[k], k); });
      return o;
    }
    return v;
  }

  ctx.route('adminTrace', 'admin', function (req, user) {
    var r = ctx.find('ai_traces', 'trace_id', ctx.text(req.trace_id, '追蹤編號', { max: 40 }));
    if (!r) throw ctx.error('NOT_FOUND', '查無此追蹤紀錄');
    var full = ctx.isFullAdmin(user);
    var out = traceSummary(r, full);
    try { out.steps = JSON.parse(r.steps); } catch (e) { out.steps = []; }
    if (!full) out.steps = redactDeep(out.steps);
    return { trace: out };
  });

  ctx.route('adminAiConfig', 'admin', function () {
    return {
      model: ctx.deps.llm ? (ctx.deps.llmModels ? ctx.deps.llmModels() : 'LLM') : ctx.ruleModel.name + '（Demo / 未設定 API Key）',
      systemPrompt: ctx.chatSystemPrompt('web'),
      tools: ctx.chatTools.definitions(),
      limits: { maxTurns: MAX_TURNS, historyTurns: HISTORY_TURNS, ratePer10Min: RATE_MAX, llmPerDay: LLM_PER_DAY }
    };
  });
});
