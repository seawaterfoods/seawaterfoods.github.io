// AI 客服（ReAct 工具迴圈）、真人接手、AI 追蹤測試
export default (test, { createTestService, assert }) => {
  const V = 'visitor-test-0001';
  const admin = call => call('demoLogin', { role: 'admin' }).token;
  const last = r => r.messages[r.messages.length - 1];
  const buyer = { customer_name: '王', phone: '0911222333', address: '台北', payment: '轉帳' };

  /** 預先排好回應的假 LLM；記錄每次收到的 messages 與 options */
  function scripted(...responses) {
    const calls = [];
    const llm = (messages, opt) => {
      calls.push({ messages: JSON.parse(JSON.stringify(messages)), tools: !!(opt && opt.tools) });
      const r = responses.shift();
      if (r instanceof Error) throw r;
      return typeof r === 'function' ? r(messages) : r;
    };
    return { llm, calls };
  }
  const toolCall = (name, args, id = 'c' + Math.random().toString(36).slice(2, 8)) =>
    ({ message: { content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, model: 'test-model', usage: { prompt_tokens: 100, completion_tokens: 10 } });
  const text = t => ({ message: { content: t }, model: 'test-model' });

  // ---------- 規則式模型（Demo 模式） ----------
  test('rules：FAQ 直接回答；商品問題經由 search_products 工具查詢', () => {
    const { call } = createTestService();
    const r = call('chat', { visitorId: V, message: '運費怎麼算？' });
    assert.equal(last(r).source, 'rules');
    assert.match(last(r).content, /1,500/);
    assert.match(last(call('chat', { visitorId: V, message: '草蝦多少錢' })).content, /活凍草蝦.*NT\$520/);
    assert.match(last(call('chat', { visitorId: V, message: '有什麼推薦？' })).content, /推薦/);
  });

  test('rules：訂單編號＋手機 → lookup_order；只有編號且不是本對話的單 → 要求手機', () => {
    const { call } = createTestService();
    const { order } = call('createOrder', { ...buyer, requestId: 'c1', items: [{ product_id: 'P001', qty: 1 }] });
    assert.match(last(call('chat', { visitorId: V, message: '查 ' + order.order_id + ' 0911-222-333' })).content, /待付款/);
    assert.match(last(call('chat', { visitorId: V, message: order.order_id })).content, /手機/);
    assert.match(last(call('chat', { visitorId: V, message: order.order_id + ' 0900000000' })).content, /查無此訂單/);
  });

  test('rules：客訴關鍵字 → request_human 工具轉真人', () => {
    const { call } = createTestService();
    const r = call('chat', { visitorId: V, message: '收到的蝦子破損了' });
    assert.equal(r.mode, 'human');
    assert.match(last(r).content, /真人/);
  });

  // ---------- ReAct 迴圈（LLM） ----------
  test('react：模型呼叫 search_products 後根據工具結果回答；商品不在 prompt 裡、FAQ 在', () => {
    const s = scripted(toolCall('search_products', { keyword: '干貝' }), text('干貝 NT$1880，還有 6 件'));
    const { call } = createTestService({ llm: s.llm });
    const r = call('chat', { visitorId: V, message: '干貝還有貨嗎' });
    assert.equal(last(r).source, 'llm');
    assert.equal(last(r).content, '干貝 NT$1880，還有 6 件');
    const system = s.calls[0].messages[0].content;
    assert.match(system, /滿 NT\$1500 免運/);
    assert.ok(!system.includes('北海道生食級干貝'));            // 商品要用工具查
    const toolMsg = s.calls[1].messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /北海道生食級干貝/);
  });

  test('react：最多 5 輪，最後一輪不帶工具；全部失敗降級為規則式', () => {
    const loop = Array.from({ length: 5 }, () => toolCall('search_products', {}));
    const s = scripted(...loop);
    const { call } = createTestService({ llm: s.llm });
    const r = call('chat', { visitorId: V, message: '運費？' });
    assert.equal(s.calls.length, 5);
    assert.equal(s.calls[4].tools, false);
    assert.equal(last(r).source, 'rules');                      // 第 5 輪還想叫工具 → 沒有回覆 → 降級

    const bad = createTestService({ llm: () => { throw new Error('timeout'); }, logError: () => {} });
    assert.equal(last(bad.call('chat', { visitorId: V, message: '運費？' })).source, 'rules');
  });

  test('react：create_order 品名與編號不符被拒；正確時建立訂單並記錄對話身分', () => {
    const s = scripted(
      toolCall('create_order', { ...buyer, items: [{ product_id: 'P001', name: '北海道干貝', qty: 1 }] }),
      toolCall('create_order', { ...buyer, items: [{ product_id: 'P003', name: '北海道生食級干貝', qty: 1 }] }),
      text('已為您下單'),
      toolCall('list_my_orders', {}), text('您有一張訂單'));
    const { call, deps } = createTestService({ llm: s.llm });
    call('chat', { visitorId: V, message: '確認' });
    const firstTool = JSON.parse(s.calls[1].messages.filter(m => m.role === 'tool')[0].content);
    assert.equal(firstTool.ok, false);
    assert.match(firstTool.error, /不符/);
    const orders = deps.repo.list('orders');
    assert.equal(orders.length, 1);
    assert.equal(orders[0].chat_session, V);
    const toolResult = s.calls[2].messages.filter(m => m.role === 'tool').pop().content;
    assert.ok(!toolResult.includes('0911222333'));               // 回給模型的訂單不含手機
    call('chat', { visitorId: V, message: '我的訂單' });
    const listed = JSON.parse(s.calls[4].messages.filter(m => m.role === 'tool').pop().content);
    assert.equal(listed.count, 1);
  });

  test('react：身分由系統注入，模型拿不到別人的訂單', () => {
    let otherId = '';
    const s = scripted(() => toolCall('lookup_order', { order_id: otherId }), text('查不到'));
    const { call } = createTestService({ llm: s.llm });
    otherId = call('createOrder', { ...buyer, requestId: 'x1', items: [{ product_id: 'P001', qty: 1 }] }).order.order_id;
    call('chat', { visitorId: V, message: '幫我查 ' + otherId });
    const res = JSON.parse(s.calls[1].messages.filter(m => m.role === 'tool').pop().content);
    assert.equal(res.ok, false);
    assert.match(res.error, /手機/);
  });

  test('react：模型重複呼叫 create_order 也只成立一張（冪等）', () => {
    const args = { ...buyer, items: [{ product_id: 'P001', name: '台灣白蝦', qty: 1 }] };
    const s = scripted(toolCall('create_order', args), toolCall('create_order', args), text('好了'));
    const { call, deps } = createTestService({ llm: s.llm });
    call('chat', { visitorId: V, message: '確認下單' });
    assert.equal(deps.repo.list('orders').length, 1);
  });

  // ---------- AI 追蹤 ----------
  test('trace：每次 AI 回覆留下追蹤（輸入、模型輪次、工具、輸出），訊息可連到追蹤', () => {
    const s = scripted(toolCall('search_products', { keyword: '蝦' }), text('有白蝦和草蝦'));
    const { call } = createTestService({ llm: s.llm });
    call('chat', { visitorId: V, message: '有蝦嗎' });
    const token = admin(call);
    const msgs = call('adminChatMessages', { token, visitorId: V }).messages;
    const traceId = msgs.find(m => m.role === 'ai').trace_id;
    assert.ok(traceId);
    const t = call('adminTrace', { token, trace_id: traceId }).trace;
    assert.equal(t.status, 'ok');
    assert.deepEqual(t.tools_used, ['search_products']);
    assert.equal(t.tokens_in, 100);
    assert.deepEqual(t.steps.map(x => x.type), ['input', 'llm', 'tool', 'llm', 'output']);
    assert.equal(call('adminTraces', { token }).traces.length, 1);
    assert.ok(call('adminAiConfig', { token }).tools.length >= 7);
    // 訪客看不到 trace_id
    assert.ok(!call('chatHistory', { visitorId: V }).messages.some(m => m.trace_id));
  });

  test('trace：LLM 失敗降級時狀態為 degraded', () => {
    const { call } = createTestService({ llm: () => null });
    call('chat', { visitorId: V, message: '運費' });
    const token = admin(call);
    assert.equal(call('adminTraces', { token }).traces[0].status, 'degraded');
  });

  // ---------- 指令與真人接手 ----------
  test('handoff：/human 轉真人後不再自動回覆，管理員回覆後訪客輪詢得到，/ai 切回', () => {
    const { call } = createTestService();
    const token = admin(call);
    assert.equal(call('chat', { visitorId: V, message: '/human' }).mode, 'human');
    const r = call('chat', { visitorId: V, message: '想指定週六到貨' });
    assert.equal(r.messages.length, 1);
    assert.equal(call('adminChatSessions', { token }).sessions.find(x => x.visitorId === V).unread, 2);
    const lastId = last(r).id;
    call('adminChatReply', { token, visitorId: V, message: '可以的，已幫您備註' });
    const h = call('chatHistory', { visitorId: V, after: lastId });
    assert.equal(h.messages.length, 1);
    assert.equal(h.messages[0].role, 'agent');
    call('adminChatMessages', { token, visitorId: V });
    assert.equal(call('adminChatSessions', { token }).sessions.find(x => x.visitorId === V).unread, 0);
    call('adminChatRelease', { token, visitorId: V });
    assert.equal(call('chat', { visitorId: V, message: '運費' }).mode, 'ai');
  });

  test('handoff：真人客服的回覆以 assistant 身分（加註）出現在模型歷史', () => {
    const s = scripted(text('好的'));
    const { call } = createTestService({ llm: s.llm });
    const token = admin(call);
    call('chat', { visitorId: V, message: '/human' });
    call('adminChatReply', { token, visitorId: V, message: '週六可以到貨' });
    call('adminChatRelease', { token, visitorId: V });
    call('chat', { visitorId: V, message: '那運費呢' });
    assert.ok(s.calls[0].messages.some(m => m.role === 'assistant' && m.content === '（真人客服）週六可以到貨'));
  });

  test('chat：/start、/orders 指令不呼叫模型；種子資料有待處理對話', () => {
    const s = scripted();
    const { call } = createTestService({ llm: s.llm });
    assert.match(last(call('chat', { visitorId: V, message: '/start' })).content, /小海/);
    assert.match(last(call('chat', { visitorId: V, message: '/orders' })).content, /還沒有訂單/);
    assert.equal(s.calls.length, 0);
    assert.ok(call('adminChatSessions', { token: admin(call) }).sessions.some(x => x.visitorId === 'demo-visitor-0001' && x.unread === 2));
  });

  test('chat：tg_ 代碼只能由伺服器端使用；限流；非法代碼', () => {
    const { call, service } = createTestService();
    assert.equal(call('chat', { visitorId: 'tg_12345678', message: 'hi' }).code, 'FORBIDDEN');
    assert.equal(service.handle({ action: 'chat', visitorId: 'tg_12345678', message: 'hi' }, { trusted: true, channel: 'telegram' }).ok, true);
    assert.equal(call('chat', { visitorId: 'bad id!', message: 'hi' }).code, 'BAD_REQUEST');
    for (let i = 0; i < 20; i++) call('chat', { visitorId: V, message: 'hi' + i });
    assert.equal(call('chat', { visitorId: V, message: 'hi' }).code, 'TOO_MANY_REQUESTS');
  });

  test('chat：Telegram 轉真人通知店家；管理員回覆預設不轉發到 Telegram，開啟 telegramAgentReply 才轉發', () => {
    const { call, service, sent } = createTestService({ config: { telegramAdminChat: '999' } });
    service.handle({ action: 'chat', visitorId: 'tg_987654321', name: 'Amy', message: '/human' }, { trusted: true, channel: 'telegram' });
    assert.ok(sent.telegram.some(m => m.chatId === '999' && m.text.startsWith('【店家通知】')));
    call('adminChatReply', { token: admin(call), visitorId: 'tg_987654321', message: '您好' });
    assert.ok(!sent.telegram.some(m => m.chatId === '987654321'));

    const on = createTestService({ config: { telegramAgentReply: true } });
    on.service.handle({ action: 'chat', visitorId: 'tg_987654321', name: 'Amy', message: '/human' }, { trusted: true, channel: 'telegram' });
    on.call('adminChatReply', { token: admin(on.call), visitorId: 'tg_987654321', message: '您好' });
    assert.ok(on.sent.telegram.some(m => m.chatId === '987654321' && m.text.includes('您好')));
  });

  test('chat：會員呼叫後台客服與追蹤 API 得到 403', () => {
    const { call } = createTestService();
    const member = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('adminChatSessions', { token: member }).code, 'FORBIDDEN');
    assert.equal(call('adminTraces', { token: member }).code, 'FORBIDDEN');
  });
  // ---------- 多國語系 ----------
  test('i18n：英文介面的規則式模型用英文回答，商品名稱換成英文', () => {
    const { call } = createTestService();
    const W = 'visitor-en-0001';
    assert.match(last(call('chat', { visitorId: W, message: 'How much is shipping?', lang: 'en' })).content, /NT\$1,500 ship free/);
    const r = last(call('chat', { visitorId: W, message: 'Do you have scallops?', lang: 'en' }));
    assert.match(r.content, /Sashimi-grade Hokkaido scallops.*NT\$1880/);
    assert.match(last(call('chat', { visitorId: W, message: '/human', lang: 'en' })).content, /human agent/);
    assert.match(last(call('chat', { visitorId: W, message: '/ai', lang: 'en' })).content, /Xiaohai/);
  });

  test('i18n：有中文字就用中文；Telegram 沒有介面語言時，英文訊息用英文回', () => {
    const { call, service } = createTestService();
    assert.match(last(call('chat', { visitorId: 'visitor-en-0002', message: '運費怎麼算？', lang: 'en' })).content, /1,500 免運/);
    const r = service.handle({ action: 'chat', visitorId: 'tg_123456789', name: 'Amy', message: 'hello' }, { trusted: true, channel: 'telegram' });
    assert.match(last(r).content, /^Hi!/);
  });

  test('i18n：英文客人的 system prompt 要求用英文回覆，LLM 失敗時降級的規則式模型也用英文', () => {
    const { llm, calls } = scripted(new Error('down'), new Error('down'));
    const { call } = createTestService({ llm });
    call('chat', { visitorId: 'visitor-en-0003', message: 'Any recommendations?', lang: 'en' });
    assert.match(calls[0].messages[0].content, /英文回覆/);
    assert.match(last(call('chat', { visitorId: 'visitor-en-0003', message: 'How much is shipping?', lang: 'en' })).content, /ship free/);
  });
};
