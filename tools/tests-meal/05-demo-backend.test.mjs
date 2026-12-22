// Demo 後端（js/demo-backend.js）與 Api.call（js/api.js）遇到 localStorage 出錯或內容被改壞時的處理
// 這兩個檔是前端程式，這裡用 loadFrontend 以 vm 載入，localStorage 換成假的
export default (test, { assert, loadFrontend }) => {
  const DEMO = { action: 'guestDraw', lat: 25.033, lng: 121.5654 };
  const DAY = 86400000;

  /** 假的 localStorage；fail 可以指定哪些方法丟例外 */
  function storage(init = {}, fail = {}) {
    const m = { ...init };
    const boom = name => { throw Object.assign(new Error(name + ' denied'), { name: 'SecurityError' }); };
    return {
      data: m,
      getItem: k => (fail.getItem ? boom('getItem') : (k in m ? m[k] : null)),
      setItem: (k, v) => (fail.setItem ? boom('setItem') : (m[k] = String(v))),
      removeItem: k => (fail.removeItem ? boom('removeItem') : delete m[k])
    };
  }
  const quiet = { error() {}, log() {}, warn() {} };
  function backend(ls) {
    return loadFrontend(['demo-backend.js'], { localStorage: ls, console: quiet }).DemoBackend;
  }

  for (const [name, db] of [
    ['缺 tables', '{"version":2}'],
    ['tables 是 null', '{"version":2,"tables":null,"empty":false}'],
    ['tables 是陣列', '{"version":2,"tables":[],"empty":false}'],
    ['少一張資料表', '{"version":2,"tables":{"restaurants":[],"menu_items":[]},"empty":false}']
  ]) {
    test(`demo-backend：版本對但內容壞掉（${name}）時重新 seed，抽選照常`, () => {
      const ls = storage({ meal_demo_db: db });
      const r = backend(ls).service().handle(DEMO);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.notEqual(r.kind, 'FALLBACK');
      const saved = JSON.parse(ls.data.meal_demo_db);
      assert.ok(saved.tables.restaurants.length > 0 && saved.tables.convenience_items.length > 0);
    });
  }

  test('demo-backend：內容完好的資料照樣沿用，不重新 seed', () => {
    const ls = storage();
    backend(ls).service();
    const db = JSON.parse(ls.data.meal_demo_db);
    db.tables.menu_items = db.tables.menu_items.slice(0, 1);   // 做個記號：只留一道菜
    ls.data.meal_demo_db = JSON.stringify(db);
    backend(ls).service();
    assert.equal(JSON.parse(ls.data.meal_demo_db).tables.menu_items.length, 1);
  });

  test('demo-backend：示範時鐘偏移超過前後 400 天、不是數字或讀不到時當成 0', () => {
    for (const v of ['1e300', String(401 * DAY), String(-401 * DAY), 'abc']) {
      assert.equal(backend(storage({ meal_clock_offset: v })).clockOffset(), 0, v);
    }
    assert.equal(backend(storage({ meal_clock_offset: String(400 * DAY) })).clockOffset(), 400 * DAY);
    assert.equal(backend(storage({ meal_clock_offset: String(-3 * DAY) })).clockOffset(), -3 * DAY);
    assert.equal(backend(storage({}, { getItem: true })).clockOffset(), 0);
  });

  test('demo-backend：偏移被改成 1e300 時，時間仍然有效，頻率限制照常（第 21 次 429）', () => {
    const B = backend(storage({ meal_clock_offset: '1e300' }));
    assert.ok(!isNaN(B.now().getTime()));
    const s = B.service();
    const codes = [];
    for (let i = 0; i < 21; i++) codes.push(s.handle(DEMO).code);
    assert.deepEqual(codes.filter(Boolean), ['RATE_LIMITED']);
    assert.equal(codes[20], 'RATE_LIMITED');
  });

  /** Promise 2 秒內沒結果就當失敗，避免 Api.call 卡住時整個測試程式等不完 */
  function within(p) {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Api.call 2 秒內沒有回應')), 2000));
    return Promise.race([p, timeout]);
  }
  /** Api.call 的延遲用 node 的 setTimeout；回傳 [結果, 錯誤, context] */
  async function apiCall(ls, action = 'demoInfo', data = {}) {
    const ctx = loadFrontend(['demo-backend.js', 'api.js'], { localStorage: ls, console: quiet, setTimeout });
    try { return [await within(ctx.Api.call(action, data)), null, ctx]; } catch (e) { return [null, e, ctx]; }
  }
  const DRAW = { lat: DEMO.lat, lng: DEMO.lng };

  test('api：localStorage 整個被封鎖時改用記憶體，連續兩次抽籤都成功', async () => {
    const ls = storage({}, { getItem: true, setItem: true, removeItem: true });
    const warns = [];
    const ctx = loadFrontend(['demo-backend.js', 'api.js'],
      { localStorage: ls, console: { ...quiet, warn: (...a) => warns.push(a) }, setTimeout });
    for (let i = 0; i < 2; i++) {
      const r = await within(ctx.Api.call('guestDraw', DRAW)).then(x => x, e => ({ failed: e.status + ' ' + e.message }));
      assert.equal(r.ok, true, `第 ${i + 1} 次：${JSON.stringify(r)}`);
      assert.notEqual(r.kind, 'FALLBACK', '記憶體裡有完整的示範資料');
    }
    assert.ok(warns.length > 0, 'save() 寫不進去時要 console.warn');
    assert.deepEqual(Object.keys(ls.data), [], '沒有寫進任何資料');
    assert.deepEqual([...ctx.timerErrors], []);
  });

  test('api：寫入示範資料時空間滿了，請求照常成功，資料只在記憶體', async () => {
    const [res, err, ctx] = await apiCall(storage({}, { setItem: true }), 'guestDraw', DRAW);
    assert.equal(err, null);
    assert.equal(res.ok, true);
    assert.notEqual(res.kind, 'FALLBACK');
    assert.deepEqual([...ctx.timerErrors], []);
  });

  test('api：seed 因為儲存空間以外的原因失敗時回 500；下一次請求重建，不沿用沒有資料的 service', async () => {
    const ls = storage();
    const ctx = loadFrontend(['demo-backend.js', 'api.js'], { localStorage: ls, console: quiet, setTimeout });
    const real = ctx.createMealService;
    let broken = true;
    ctx.createMealService = deps => {
      const s = real(deps);
      const seed = s.seed;
      s.seed = () => { if (broken) { broken = false; throw new Error('seed 壞了'); } return seed(); };
      return s;
    };
    const err = await within(ctx.Api.call('guestDraw', DRAW)).then(() => null, e => e);
    assert.deepEqual([...ctx.timerErrors], [], '例外要在 Api.call 裡接住，不能從計時器丟出去');
    assert.equal(err && err.status, 500);
    assert.equal(err.code, 'INTERNAL_ERROR');
    const r = await within(ctx.Api.call('guestDraw', DRAW));
    assert.equal(r.ok, true);
    assert.notEqual(r.kind, 'FALLBACK', '重建後有完整的示範資料');
    assert.deepEqual([...ctx.timerErrors], []);
  });

  test('api：只是清舊 key 失敗（removeItem 丟例外）不影響請求', async () => {
    const [res, err] = await apiCall(storage({}, { removeItem: true }));
    assert.equal(err, null);
    assert.equal(res.ok, true);
  });
};
