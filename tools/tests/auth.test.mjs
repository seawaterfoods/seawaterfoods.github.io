// 會員、JWT 與角色權限測試
export default (test, { createTestService, assert }) => {
  test('auth：示範帳號可用密碼登入並取得 JWT', () => {
    const { call } = createTestService();
    const r = call('login', { email: 'member@seawater.example', password: 'member1234' });
    assert.equal(r.ok, true);
    assert.equal(r.user.role, 'member');
    assert.equal(r.token.split('.').length, 3);
    assert.equal(r.user.pass_hash, undefined, '不可回傳密碼雜湊');
  });

  test('auth：密碼錯誤與帳號不存在回傳相同訊息', () => {
    const { call } = createTestService();
    const a = call('login', { email: 'member@seawater.example', password: 'wrong1234' });
    const b = call('login', { email: 'nobody@seawater.example', password: 'wrong1234' });
    assert.equal(a.code, 'UNAUTHORIZED');
    assert.equal(a.error, b.error);
  });

  test('auth：連續失敗 5 次後鎖定', () => {
    const { call } = createTestService();
    for (let i = 0; i < 5; i++) call('login', { email: 'member@seawater.example', password: 'bad' + i + 'xxxx' });
    const r = call('login', { email: 'member@seawater.example', password: 'member1234' });
    assert.equal(r.code, 'TOO_MANY_REQUESTS');
  });

  test('auth：註冊驗證 Email、密碼強度與重複', () => {
    const { call } = createTestService();
    assert.equal(call('register', { email: 'bad', password: 'abc12345', name: 'A', phone: '0911222333' }).code, 'BAD_REQUEST');
    assert.equal(call('register', { email: 'a@b.co', password: 'abcdefgh', name: 'A', phone: '0911222333' }).code, 'BAD_REQUEST');
    const ok = call('register', { email: 'A@B.co', password: 'abc12345', name: 'A', phone: '0911222333' });
    assert.equal(ok.ok, true);
    assert.equal(ok.user.email, 'a@b.co');
    assert.equal(call('register', { email: 'a@b.co', password: 'abc12345', name: 'A', phone: '0911222333' }).code, 'CONFLICT');
  });

  test('auth：竄改 payload 或用其他金鑰簽的 token 會被拒絕', () => {
    const { call, ctx } = createTestService();
    const { token } = call('login', { email: 'member@seawater.example', password: 'member1234' });
    const [h, , s] = token.split('.');
    const forged = ctx.ShopCrypto.base64Url(JSON.stringify({ sub: 'U-ADMIN', role: 'admin', exp: 9999999999 }));
    assert.equal(call('me', { token: h + '.' + forged + '.' + s }).code, 'UNAUTHORIZED');
    const other = ctx.ShopJwt.sign({ sub: 'U-ADMIN', role: 'admin', exp: 9999999999 }, 'another-secret');
    assert.equal(call('me', { token: other }).code, 'UNAUTHORIZED');
    const none = ctx.ShopCrypto.base64Url('{"alg":"none","typ":"JWT"}') + '.' + forged + '.';
    assert.equal(call('me', { token: none }).code, 'UNAUTHORIZED');
  });

  test('auth：過期 token 會被拒絕', () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const { call } = createTestService({ now: () => now });
    const { token } = call('demoLogin', { role: 'member' });
    assert.equal(call('me', { token }).ok, true);
    now = new Date(now.getTime() + 2 * 3600 * 1000 + 1000);
    assert.equal(call('me', { token }).code, 'UNAUTHORIZED');
  });

  test('rbac：member 不能呼叫 admin action；未登入不能呼叫 member action', () => {
    const { service, call } = createTestService();
    service.handle; // eslint
    assert.equal(call('me').code, 'UNAUTHORIZED');
    const { token } = call('demoLogin', { role: 'member' });
    const adminAction = service.actions().find(a => a.access === 'admin');
    if (adminAction) assert.equal(call(adminAction.action, { token }).code, 'FORBIDDEN');
  });
};
