// 登入、JWT、角色、錯誤格式
export default (test, { createTestService, assert }) => {
  test('auth：示範帳號登入拿到 token 與角色', () => {
    const { call } = createTestService();
    const r = call('login', { username: 'user1', password: 'demo-user1' });
    assert.equal(r.ok, true);
    assert.equal(r.role, 'USER');
    assert.equal(r.token.split('.').length, 3);
    assert.equal(call('login', { username: 'admin', password: 'demo-admin' }).role, 'ADMIN');
  });

  test('auth：帳號不存在與密碼錯誤回同一個錯誤', () => {
    const { call } = createTestService();
    const a = call('login', { username: 'nobody', password: 'x' });
    const b = call('login', { username: 'user1', password: 'wrong' });
    assert.equal(a.code, 'INVALID_CREDENTIALS');
    assert.equal(a.status, 401);
    assert.deepEqual([a.code, a.error], [b.code, b.error]);
  });

  test('auth：帳號不存在時也會跑一次密碼雜湊（不能從快慢猜出帳號）', () => {
    let hashed = 0;
    const { call, ctx } = createTestService();
    const orig = ctx.ShopCrypto.pbkdf2Hex;
    ctx.ShopCrypto.pbkdf2Hex = (...a) => { hashed++; return orig(...a); };
    call('login', { username: 'warm-up', password: 'wrong' });   // 第一次會先算好假雜湊
    hashed = 0;
    call('login', { username: 'user1', password: 'wrong' });
    const forExisting = hashed;
    hashed = 0;
    call('login', { username: 'nobody', password: 'wrong' });
    assert.equal(forExisting, 1);
    assert.equal(hashed, 1);
  });

  test('auth：沒帶 token 回 401，壞掉的 token 也是 401', () => {
    const { call } = createTestService();
    assert.equal(call('me').code, 'UNAUTHENTICATED');
    assert.equal(call('me', { token: 'a.b.c' }).status, 401);
  });

  test('auth：token 過期後失效', () => {
    const { call, setNow } = createTestService();
    const { token } = call('login', { username: 'user1', password: 'demo-user1' });
    assert.equal(call('me', { token }).user.username, 'user1');
    setNow('2026-12-22 14:01');
    assert.equal(call('me', { token }).code, 'UNAUTHENTICATED');
  });

  test('auth：未知 action 回 404，錯誤帶 code 與 status', () => {
    const { call } = createTestService();
    const r = call('constructor');
    assert.deepEqual([r.ok, r.code, r.status], [false, 'NOT_FOUND', 404]);
  });

  test('demoInfo：示範地點與代碼表', () => {
    const { call } = createTestService();
    const r = call('demoInfo');
    assert.equal(r.location.name, '示範廣場');
    assert.equal(r.enums.categories.length, 11);
    assert.equal(r.enums.radius.WALK, 800);
  });
};
