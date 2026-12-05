// AI 客服與真人接手測試
export default (test, { createTestService, assert }) => {
  const V = 'visitor-test-0001';
  const admin = call => call('demoLogin', { role: 'admin' }).token;
  const last = r => r.messages[r.messages.length - 1];

  test('chat：沒有 LLM 時用規則式回覆（運費、商品）', () => {
    const { call } = createTestService();
    const r = call('chat', { visitorId: V, message: '運費怎麼算？' });
    assert.equal(r.ok, true);
    assert.equal(last(r).source, 'rules');
    assert.match(last(r).content, /1500/);
    assert.match(last(call('chat', { visitorId: V, message: '草蝦多少錢' })).content, /活凍草蝦.*NT\$520/);
  });

  test('chat：有 LLM 時帶入商店資料與對話歷史；LLM 失敗降級為規則', () => {
    let seen;
    const { call } = createTestService({ llm: msgs => { seen = msgs; return '您好，運費 160 元'; } });
    call('chat', { visitorId: V, message: '你好' });
    const r = call('chat', { visitorId: V, message: '運費？' });
    assert.equal(last(r).source, 'llm');
    assert.equal(seen[0].role, 'system');
    assert.match(seen[0].content, /台灣白蝦/);
    assert.equal(seen[seen.length - 1].content, '運費？');
    assert.ok(seen.some(m => m.role === 'assistant'));

    const bad = createTestService({ llm: () => { throw new Error('timeout'); }, logError: () => {} });
    assert.equal(last(bad.call('chat', { visitorId: V, message: '運費？' })).source, 'rules');
  });

  test('chat：訂單編號＋手機直接查資料庫，不經過 LLM', () => {
    let llmCalled = false;
    const { call } = createTestService({ llm: () => { llmCalled = true; return 'x'; } });
    const { order } = call('createOrder', { customer_name: '王', phone: '0911222333', address: '台北', payment: '轉帳', requestId: 'c1', items: [{ product_id: 'P001', qty: 1 }] });
    const r = call('chat', { visitorId: V, message: '幫我查 ' + order.order_id + ' 0911-222-333' });
    assert.equal(last(r).source, 'order');
    assert.match(last(r).content, /待付款/);
    assert.match(last(call('chat', { visitorId: V, message: order.order_id })).content, /手機/);
    assert.match(last(call('chat', { visitorId: V, message: order.order_id + ' 0900000000' })).content, /查不到/);
    assert.equal(llmCalled, false);
  });

  test('handoff：/human 轉真人後不再自動回覆，管理員回覆後訪客輪詢得到，/ai 切回', () => {
    const { call } = createTestService();
    const token = admin(call);
    assert.equal(call('chat', { visitorId: V, message: '/human' }).mode, 'human');
    const r = call('chat', { visitorId: V, message: '想指定週六到貨' });
    assert.equal(r.messages.length, 1);
    const s = call('adminChatSessions', { token }).sessions.find(x => x.visitorId === V);
    assert.equal(s.unread, 2);
    const lastId = last(r).id;
    call('adminChatReply', { token, visitorId: V, message: '可以的，已幫您備註' });
    const h = call('chatHistory', { visitorId: V, after: lastId });
    assert.equal(h.messages.length, 1);
    assert.equal(h.messages[0].role, 'agent');
    assert.equal(call('adminChatMessages', { token, visitorId: V }).ok, true);
    assert.equal(call('adminChatSessions', { token }).sessions.find(x => x.visitorId === V).unread, 0);
    call('adminChatRelease', { token, visitorId: V });
    assert.equal(call('chat', { visitorId: V, message: '運費' }).mode, 'ai');
  });

  test('handoff：關鍵字「真人」也會轉接；種子資料有一段待處理對話', () => {
    const { call } = createTestService();
    assert.equal(call('chat', { visitorId: V, message: '我要找真人' }).mode, 'human');
    const sessions = call('adminChatSessions', { token: admin(call) }).sessions;
    assert.ok(sessions.some(s => s.visitorId === 'demo-visitor-0001' && s.unread === 2));
  });

  test('chat：tg_ 代碼只能由伺服器端使用；限流；非法代碼', () => {
    const { call, service } = createTestService();
    assert.equal(call('chat', { visitorId: 'tg_12345678', message: 'hi' }).code, 'FORBIDDEN');
    assert.equal(service.handle({ action: 'chat', visitorId: 'tg_12345678', message: 'hi' }, { trusted: true, channel: 'telegram' }).ok, true);
    assert.equal(call('chat', { visitorId: 'bad id!', message: 'hi' }).code, 'BAD_REQUEST');
    for (let i = 0; i < 10; i++) call('chat', { visitorId: V, message: 'hi' + i });
    assert.equal(call('chat', { visitorId: V, message: 'hi' }).code, 'TOO_MANY_REQUESTS');
  });

  test('chat：Telegram 對話的管理員回覆會送回 Telegram', () => {
    const { call, service, sent } = createTestService();
    service.handle({ action: 'chat', visitorId: 'tg_987654321', name: 'Amy', message: '/human' }, { trusted: true, channel: 'telegram' });
    call('adminChatReply', { token: admin(call), visitorId: 'tg_987654321', message: '您好' });
    assert.ok(sent.telegram.some(m => m.chatId === '987654321' && m.text.includes('您好')));
  });

  test('chat：會員呼叫後台客服 API 得到 403', () => {
    const { call } = createTestService();
    const member = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('adminChatSessions', { token: member }).code, 'FORBIDDEN');
  });
};
