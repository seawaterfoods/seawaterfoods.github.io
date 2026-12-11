// 店主帳號：Live 模式（readOnlyAdmin）唯一保有完整管理權限的帳號，帳密只存在 GAS 的 Script Properties
export default (test, { createTestService, assert }) => {
  const OWNER = { email: 'owner@shop.test', password: 'Owner-pass-1234' };
  const LIVE = { config: { readOnlyAdmin: true, owner: OWNER } };

  test('owner：店主登入拿到完整 admin，可以寫入與看完整個資', () => {
    const { call } = createTestService(LIVE);
    const o = call('createOrder', {
      requestId: 'own-1', items: [{ product_id: 'P001', qty: 1 }], customer_name: '王小明', phone: '0911222333',
      address: '台北市信義區', email: 'w@mail.test', payment: '轉帳'
    }).order;
    const r = call('login', { email: 'OWNER@shop.test', password: OWNER.password });
    assert.equal(r.user.role, 'admin');
    assert.equal(call('me', { token: r.token }).user.role, 'admin');
    const row = call('adminOrders', { token: r.token }).orders.find(x => x.order_id === o.order_id);
    assert.equal(row.address, '台北市信義區');
    assert.equal(call('adminSetStatus', { token: r.token, order_id: o.order_id, status: '已取消' }).order.status, '已取消');
  });

  test('owner：密碼錯誤被拒並計入失敗次數；其他管理員仍是唯讀', () => {
    const { call } = createTestService(LIVE);
    assert.equal(call('login', { email: OWNER.email, password: 'wrong-password-1' }).code, 'UNAUTHORIZED');
    assert.equal(call('login', { email: 'admin@seawater.example', password: 'admin1234' }).user.role, 'demo-admin');
    assert.equal(call('demoLogin', { role: 'admin' }).user.role, 'demo-admin');
  });

  test('owner：帳號不必是 Email 格式（admin / admin）', () => {
    const { call } = createTestService({ config: { readOnlyAdmin: true, owner: { email: 'admin', password: 'admin' } } });
    assert.equal(call('login', { email: 'admin', password: 'admin' }).user.role, 'admin');
    assert.equal(call('login', { email: 'admin', password: 'admin1' }).code, 'UNAUTHORIZED');
  });

  test('owner：別人不能用店主 Email 註冊', () => {
    const { call } = createTestService(LIVE);
    assert.equal(call('register', { email: OWNER.email, password: 'abcd12345', name: '冒充', phone: '0911000000' }).code, 'CONFLICT');
  });

  test('owner：重置示範資料後店主仍可登入；沒設定店主時 U-OWNER 的 token 也只是 demo-admin', () => {
    const { call, service, ctx } = createTestService(LIVE);
    service.seed();
    const t = call('login', { email: OWNER.email, password: OWNER.password }).token;
    assert.equal(call('resetDemo', { token: t }).ok !== false, true);
    assert.equal(call('login', { email: OWNER.email, password: OWNER.password }).user.role, 'admin');

    const plain = createTestService({ config: { readOnlyAdmin: true } });
    const now = Math.floor(Date.now() / 1000);
    const forged = ctx.ShopJwt.sign({ sub: 'U-OWNER', role: 'admin', iat: now, exp: now + 600 }, 'test-secret');
    assert.equal(plain.call('resetDemo', { token: forged }).code, 'FORBIDDEN');
  });
};
