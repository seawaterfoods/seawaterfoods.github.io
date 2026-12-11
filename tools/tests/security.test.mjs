// 安全性與健壯度回歸測試（來自 QA 全專案掃描的發現，修正後保持綠燈）
export default (test, { createTestService, assert }) => {
  const CARD = { number: '4242424242424242', exp: '12/39', cvc: '123' };
  let seq = 0;
  const order = (call, over = {}) => call('createOrder', {
    requestId: 'sec-' + (++seq) + '-' + Date.now().toString(36), items: [{ product_id: 'P001', qty: 1 }],
    customer_name: '王小明', phone: '0911222333', address: '台北市信義區松仁路 100 號', email: 'victim@mail.test', payment: '信用卡', ...over
  });
  const LIVE = { config: { readOnlyAdmin: true } };

  // ---------- Live 示範管理員唯讀 ----------
  test('security：Live 模式示範管理員降為 demo-admin，訂單個資遮罩', () => {
    const { call } = createTestService(LIVE);
    const o = order(call).order;
    const admin = call('demoLogin', { role: 'admin' });
    assert.equal(admin.user.role, 'demo-admin');
    const row = call('adminOrders', { token: admin.token }).orders.find(x => x.order_id === o.order_id);
    assert.equal(row.address, '');
    assert.equal(row.email, '');
    assert.equal(row.phone, '0911***333');
    assert.equal(row.customer_name, '王○○');
    // 不能用手機搜尋來確認某人有沒有下單
    assert.equal(call('adminOrders', { token: admin.token, q: '0911222333' }).orders.length, 0);
  });

  test('security：用公開密碼登入的管理員一樣是唯讀；舊的 admin token 也會被降級', () => {
    const { call, ctx } = createTestService(LIVE);
    assert.equal(call('login', { email: 'admin@seawater.example', password: 'admin1234' }).user.role, 'demo-admin');
    const now = Math.floor(Date.now() / 1000);
    const old = ctx.ShopJwt.sign({ sub: 'U-ADMIN', role: 'admin', name: '店長小海', iat: now, exp: now + 600 }, 'test-secret');
    assert.equal(call('resetDemo', { token: old }).code, 'FORBIDDEN');
  });

  test('security：demo-admin 所有寫入都被拒絕', () => {
    const { call, service } = createTestService(LIVE);
    const o = order(call).order;
    const t = call('demoLogin', { role: 'admin' }).token;
    service.handle({ action: 'chat', visitorId: 'tg_123456789', message: '你好' }, { trusted: true, channel: 'telegram' });
    const writes = [
      ['adminSetStatus', { order_id: o.order_id, status: '已付款' }],
      ['adminSaveProduct', { product: { name: 'x', category: 'x', origin: 'x', unit: 'x', price: 1, stock: 1 } }],
      ['adminDeleteProduct', { id: 'P001' }],
      ['adminChatReply', { visitorId: 'tg_123456789', message: 'hi' }],
      ['adminChatRelease', { visitorId: 'tg_123456789' }],
      ['resetDemo', {}]
    ];
    for (const [action, data] of writes) assert.equal(call(action, { token: t, ...data }).code, 'FORBIDDEN', action);
    // 唯讀也不能取消別人的單（只有完整管理員可以）
    assert.equal(call('cancelOrder', { token: t, order_id: o.order_id }).code, 'NOT_FOUND');
  });

  test('security：demo-admin 看客服對話、AI 追蹤、寄信紀錄時手機與 Email 被遮罩', () => {
    const { call, service } = createTestService(LIVE);
    const V = 'visitor-sec-0001';
    call('chat', { visitorId: V, name: '陳大文', message: '我的手機 0912-345-678，email a.b@mail.test' });
    order(call);
    const t = call('demoLogin', { role: 'admin' }).token;
    const msgs = call('adminChatMessages', { token: t, visitorId: V });
    assert.equal(msgs.session.name, '陳○○');
    const text = msgs.messages.map(m => m.content).join('\n');
    assert.ok(!/0912-345-678|a\.b@mail\.test/.test(text), text);
    const trace = call('adminTraces', { token: t, visitorId: V }).traces[0];
    assert.ok(!/0912-345-678/.test(trace.user_text));
    const mail = call('adminOutbox', { token: t }).mails.find(m => /訂單/.test(m.subject));
    assert.ok(!/victim@mail\.test/.test(mail.to) && !/王小明/.test(mail.body), JSON.stringify(mail));
  });

  test('security：瀏覽器 Demo 模式（沒有 readOnlyAdmin）仍是完整管理員', () => {
    const { call } = createTestService();
    const o = order(call).order;
    const t = call('demoLogin', { role: 'admin' }).token;
    assert.equal(call('adminSetStatus', { token: t, order_id: o.order_id, status: '已付款' }).order.status, '已付款');
    assert.equal(call('adminOrders', { token: t }).orders.find(x => x.order_id === o.order_id).address, '台北市信義區松仁路 100 號');
  });

  // ---------- 付款 ----------
  test('security：同一訂單併發付款只成功一次（付款整段在鎖內）', () => {
    // 模擬兩個 GAS 執行：第一個請求寫入付款紀錄的瞬間，第二個請求抵達。
    // 鎖和 GAS 一樣可重入；別的請求在鎖被持有時要等到釋放才執行（這裡用延後執行模擬）
    let depth = 0, fired = false, second = null;
    const deferred = [];
    const { call, deps } = createTestService();
    deps.lock = fn => { depth++; try { return fn(); } finally { if (--depth === 0) while (deferred.length) deferred.shift()(); } };
    const insert = deps.repo.insert;
    deps.repo.insert = (t, r) => {
      const out = insert(t, r);
      if (t === 'payments' && !fired && second) { fired = true; if (depth > 0) deferred.push(second); else second(); }
      return out;
    };
    const o = order(call).order;
    const pay = () => call('payOrder', { order_id: o.order_id, phone: '0911222333', card: CARD });
    second = pay;
    pay();
    assert.equal(deps.repo.list('payments').filter(p => p.order_id === o.order_id && p.result === 'success').length, 1);
  });

  test('security：其他會員用訂單編號＋手機呼叫 payOrder 只拿到遮罩版', () => {
    const { call } = createTestService();
    const o = order(call).order;
    call('payOrder', { order_id: o.order_id, phone: '0911222333', card: CARD });
    const stranger = call('register', { email: 'stranger@mail.test', password: 'abcd1234', name: '路人', phone: '0933000111' });
    const r = call('payOrder', { token: stranger.token, order_id: o.order_id, phone: '0911222333', card: {} });
    assert.equal(r.alreadyPaid, true);
    assert.equal(r.order.address, '');
    assert.equal(r.order.email, '');
  });

  // ---------- 下單 ----------
  test('security：product_id 為 __proto__ 不會建立空訂單', () => {
    const { call } = createTestService();
    const r = order(call, { items: [{ product_id: '__proto__', qty: 1 }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'BAD_REQUEST');
  });

  test('security：拿別人的 requestId 重送只拿到遮罩版；本人重送仍拿到完整版', () => {
    const { call } = createTestService();
    order(call, { requestId: 'shared-req-0001' });
    const other = order(call, { requestId: 'shared-req-0001', customer_name: '攻擊者', phone: '0900111222', address: '別處' });
    assert.equal(other.duplicated, true);
    assert.equal(other.order.address, '');
    const self = order(call, { requestId: 'shared-req-0001' });
    assert.equal(self.order.address, '台北市信義區松仁路 100 號');
  });

  test('security：Live 下單限流——同一支手機最多 3 張待付款、全站每 10 分鐘上限', () => {
    const { call } = createTestService({ config: { maxPendingPerPhone: 3, orderRateMax: 5 } });
    for (let i = 0; i < 3; i++) assert.equal(order(call).ok, true);
    assert.equal(order(call).code, 'CONFLICT');
    order(call, { phone: '0922000001' });
    assert.equal(order(call, { phone: '0922000002' }).code, 'TOO_MANY_REQUESTS');
  });

  test('security：逾時未付款訂單自動取消並回補庫存', () => {
    let now = Date.now();
    const { call, service } = createTestService({ now: () => new Date(now) });
    const before = call('shopInfo').products.find(p => p.id === 'P003').stock;
    const o = order(call, { items: [{ product_id: 'P003', qty: 2 }] }).order;
    const ids = h => JSON.parse(JSON.stringify(service.expirePendingOrders(h)));   // vm 內的陣列，轉成一般陣列再比較
    assert.deepEqual(ids(2), []);          // 還沒逾時
    now += 3 * 3600 * 1000;
    assert.deepEqual(ids(2), [o.order_id]);
    assert.equal(call('lookupOrder', { order_id: o.order_id, phone: '0911222333' }).order.status, '已取消');
    assert.equal(call('shopInfo').products.find(p => p.id === 'P003').stock, before);
  });

  test('security：以手機驗證查單／取消，同一支手機猜錯 10 次後暫停', () => {
    const { call } = createTestService();
    const o = order(call).order;
    for (let i = 0; i < 10; i++) assert.equal(call('cancelOrder', { order_id: 'SW20000101' + i, phone: '0911222333' }).code, 'NOT_FOUND');
    assert.equal(call('cancelOrder', { order_id: o.order_id, phone: '0911222333' }).code, 'TOO_MANY_REQUESTS');
    assert.equal(call('lookupOrder', { order_id: o.order_id, phone: '0911222333' }).code, 'TOO_MANY_REQUESTS');
  });

  test('security：訂單編號是 SW + 日期 + 8 位 hex', () => {
    const { call } = createTestService();
    assert.match(order(call).order.order_id, /^SW\d{8}[0-9A-F]{8}$/);
  });

  // ---------- 錯誤紀錄 ----------
  test('security：內部錯誤紀錄不含密碼與 token；原型鏈上的名稱回 NOT_FOUND', () => {
    const logs = [];
    const { call } = createTestService({ logError: (e, req) => logs.push(JSON.stringify(req || {})) });
    const tok = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('constructor', { token: tok, password: 'MySecret123' }).code, 'NOT_FOUND');
    assert.equal(call('toString').code, 'NOT_FOUND');
    // 讓 handler 拋出非預期錯誤，確認紀錄有去敏感化
    const r = call('login', { email: { toString: null }, password: 'MySecret123', token: tok });
    assert.equal(r.code, 'INTERNAL');
    assert.ok(logs.length && logs.every(l => !l.includes('MySecret123') && !l.includes(tok)), logs.join('\n'));
  });
};
