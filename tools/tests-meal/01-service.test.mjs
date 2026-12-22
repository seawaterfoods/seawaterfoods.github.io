// 單一入口、錯誤格式、demoInfo（部落格版只有遊客模式，沒有登入）
export default (test, { createTestService, assert }) => {
  test('service：未知 action 回 404，錯誤帶 code 與 status', () => {
    const { call } = createTestService();
    const r = call('constructor');
    assert.deepEqual([r.ok, r.code, r.status], [false, 'NOT_FOUND', 404]);
  });

  test('service：登入相關的 action 都不存在，所有 action 都是公開的', () => {
    const { call, service } = createTestService();
    for (const action of ['login', 'me']) assert.equal(call(action).code, 'NOT_FOUND', action);
    const actions = JSON.parse(JSON.stringify(service.actions()));
    assert.ok(actions.length > 0);
    for (const a of actions) assert.equal(a.access, 'public', a.action);
  });

  test('service：只能註冊公開的 action', () => {
    const { ctx } = createTestService();
    ctx.MealModules.push(c => c.route('secret', 'user', () => ({})));
    try {
      assert.throws(() => ctx.createMealService({ repo: { list: () => [], reset: () => {} } }), /只有公開的 action/);
    } finally {
      ctx.MealModules.pop();
    }
  });

  test('service：沒預期到的例外回 INTERNAL_ERROR，錯誤紀錄不含請求內容', () => {
    const { call, ctx, deps, errors } = createTestService({ quietErrors: true });
    ctx.MealModules.push(c => c.route('boom', 'public', () => { throw new Error('壞掉了'); }));
    let svc;
    try { svc = ctx.createMealService(deps); } finally { ctx.MealModules.pop(); }
    const r = JSON.parse(JSON.stringify(svc.handle({ action: 'boom', lat: 25.033, lng: 121.5654 })));
    assert.deepEqual([r.ok, r.code, r.status, r.error], [false, 'INTERNAL_ERROR', 500, '系統忙碌中，請稍後再試']);
    assert.equal(errors.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(errors[0].req)), { action: 'boom' });
    assert.equal(call('demoInfo').ok, true, '原本的 service 不受影響');
  });

  test('demoInfo：示範地點與代碼表，沒有帳號', () => {
    const { call } = createTestService();
    const r = call('demoInfo');
    assert.equal(r.location.name, '示範廣場');
    assert.equal(r.enums.categories.length, 11);
    assert.equal(r.enums.defaultRadius, 1500);
    assert.equal(r.accounts, undefined);
  });
};
