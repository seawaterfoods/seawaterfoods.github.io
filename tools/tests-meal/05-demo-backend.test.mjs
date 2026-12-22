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
  const quiet = { error() {}, log() {} };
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

  /** Api.call 的延遲用 node 的 setTimeout；回傳 [結果, 錯誤] */
  async function apiCall(ls, action = 'demoInfo') {
    const ctx = loadFrontend(['demo-backend.js', 'api.js'], { localStorage: ls, console: quiet, setTimeout });
    const p = ctx.Api.call(action, {});
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Api.call 2 秒內沒有回應')), 2000));
    try { return [await Promise.race([p, timeout]), null, ctx]; } catch (e) { return [null, e, ctx]; }
  }

  test('api：localStorage 整個被封鎖時 Api.call 失敗並回 500，不會一直等', async () => {
    const [res, err] = await apiCall(storage({}, { getItem: true, setItem: true, removeItem: true }));
    assert.equal(res, null);
    assert.equal(err.status, 500);
    assert.equal(err.code, 'INTERNAL_ERROR');
    assert.match(err.message, /儲存空間/);
  });

  test('api：寫入示範資料時空間滿了，回 500；之後空間恢復，下一次請求重建成功', async () => {
    const ls = storage({}, { setItem: true });
    const ctx = loadFrontend(['demo-backend.js', 'api.js'], { localStorage: ls, console: quiet, setTimeout });
    const err = await ctx.Api.call('guestDraw', {}).then(() => null, e => e);
    assert.equal(err && err.status, 500);
    ls.setItem = (k, v) => { ls.data[k] = String(v); };
    const r = await ctx.Api.call('guestDraw', { lat: DEMO.lat, lng: DEMO.lng });
    assert.equal(r.ok, true);
    assert.notEqual(r.kind, 'FALLBACK', '重建後有完整的示範資料');
  });

  test('api：只是清舊 key 失敗（removeItem 丟例外）不影響請求', async () => {
    const [res, err] = await apiCall(storage({}, { removeItem: true }));
    assert.equal(err, null);
    assert.equal(res.ok, true);
  });
};
