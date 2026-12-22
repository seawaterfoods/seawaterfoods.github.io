// 遊客抽選 API（guestDraw）：保底兩種 tip、半徑、營業時間、頻率限制、lat/lng 驗證、回應形狀
// Java 對照：src/test/java/tw/mealdraw/guest/GuestApiTest.java、draw/DrawResponseTest.java
export default (test, { createTestService, assert }) => {
  const DEMO = { lat: 25.033, lng: 121.5654 };
  const FAR_AWAY = { lat: 23.0, lng: 120.0 };
  const KEYS = ['category', 'categoryLabel', 'closesAt', 'curatedOn', 'dineIn', 'distanceMeters', 'id', 'items',
    'kind', 'menuNote', 'ok', 'price', 'priceRange', 'storeName', 'takeout', 'tip'];
  const TIP_NO_LOCATION = '沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店';
  const TIP_NO_STORE = '附近目前沒有營業中的店，先給你超商組合或一個類別';
  /** 緯度往北移動約 m 公尺 */
  const north = (lat, m) => lat + m / 111195;

  /** 頻率限制的測試以外，每次呼叫用不同的 clientKey，避免撞到每分鐘 20 次 */
  function service(opt) {
    const t = createTestService(opt);
    let n = 0;
    t.draw = (data = {}) => t.call('guestDraw', data, { clientKey: 'k' + (n++) });
    return t;
  }

  test('guest：不給位置回保底，tip 說明沒有位置（guest_withoutLocation_fallback）', () => {
    const { draw } = service();
    const r = draw();
    assert.deepEqual(Object.keys(r).sort(), KEYS);
    assert.deepEqual([r.ok, r.kind, r.id, r.storeName, r.distanceMeters, r.closesAt], [true, 'FALLBACK', null, null, null, null]);
    assert.equal(r.items.length, 3);
    assert.notEqual(r.category, 'CONVENIENCE');
    assert.equal(r.tip, TIP_NO_LOCATION);
    assert.equal(draw({ lat: null, lng: null }).tip, TIP_NO_LOCATION, 'null 等於沒給');
  });

  test('guest：保底的形狀：價格區間是三格加總、類別有中文、整理日期取最晚的品類', () => {
    const { draw, deps } = service();
    const rows = deps.repo.list('convenience_items');
    for (const row of rows.filter(x => x.slot === 'MAIN')) deps.repo.update('convenience_items', 'id', row.id, { curated_on: '2026-12-30' });
    const byName = Object.fromEntries(rows.map(x => [x.name, x]));
    for (let i = 0; i < 30; i++) {
      const r = draw();
      const [min, max] = r.priceRange.split('~').map(Number);
      assert.equal(min, r.items.reduce((n, x) => n + byName[x].price_min, 0));
      assert.equal(max, r.items.reduce((n, x) => n + byName[x].price_max, 0));
      assert.deepEqual([r.price, r.dineIn, r.takeout, r.menuNote], [null, null, null, null]);
      assert.equal(r.curatedOn, '2026-12-30', '主食的整理日期最晚');
      assert.equal(typeof r.categoryLabel, 'string');
      assert.notEqual(r.categoryLabel, r.category);
    }
  });

  test('guest：保底湊不出組合時只給類別，items 為空、價格與整理日期為 null', () => {
    const { draw, deps } = service();
    for (const row of deps.repo.list('convenience_items').filter(x => x.slot === 'DRINK')) {
      deps.repo.update('convenience_items', 'id', row.id, { active: false });
    }
    const r = draw();
    assert.deepEqual([r.kind, r.items, r.priceRange, r.curatedOn], ['FALLBACK', [], null, null]);
    assert.notEqual(r.category, 'CONVENIENCE');
  });

  test('guest：附近沒有店回保底，tip 說明附近沒有營業中的店（guest_nothingNearby_fallback）', () => {
    const { draw } = service();
    const r = draw(FAR_AWAY);
    assert.equal(r.kind, 'FALLBACK');
    assert.equal(r.tip, TIP_NO_STORE);
    assert.equal(r.items.length, 3);
  });

  test('guest：示範廣場抽得到餐廳與超商，都在 1500 公尺內（guest_withLocation_returnsStore）', () => {
    const { draw } = service();
    const kinds = new Set();
    const stores = new Set();
    for (let i = 0; i < 300; i++) {
      const r = draw(DEMO);
      assert.ok(r.kind === 'RESTAURANT' || r.kind === 'CONVENIENCE', r.kind);
      assert.ok(r.storeName, '有店名');
      assert.ok(r.distanceMeters <= 1500, String(r.distanceMeters));
      assert.ok(r.items[0]);
      assert.deepEqual([r.id, r.tip], [null, null]);
      kinds.add(r.kind);
      stores.add(r.storeName);
    }
    assert.deepEqual([...kinds].sort(), ['CONVENIENCE', 'RESTAURANT']);
    for (const name of ['巷口小吃部', '夜貓麵攤', '日光簡餐']) assert.ok(!stores.has(name), name + '（R016～R018）不會出現');
  });

  test('guest：半徑固定 1500 公尺，1490 公尺的店抽得到，1510 公尺的抽不到', () => {
    const places = [
      ['C1', '近的超商', 'CONVENIENCE', north(25, 1490), 121.5, 'ALWAYS', []],
      ['C2', '遠的超商', 'CONVENIENCE', north(25, 1510), 121.5, 'ALWAYS', []]
    ];
    const { draw } = service({ deps: { places } });
    for (let i = 0; i < 40; i++) {
      const r = draw({ lat: 25, lng: 121.5 });
      assert.equal(r.storeName, '近的超商');
      assert.ok(r.distanceMeters > 1450 && r.distanceMeters <= 1500, String(r.distanceMeters));
    }
    const r = draw({ lat: north(25, -30), lng: 121.5 });
    assert.deepEqual([r.kind, r.tip], ['FALLBACK', TIP_NO_STORE], '往南 30 公尺，兩家都超過 1500 公尺');
  });

  test('guest：凌晨 3 點只剩 24 小時的超商；附近只有餐廳就給保底', () => {
    const { draw, setNow } = service();
    setNow('2026-12-23 03:00');
    for (let i = 0; i < 50; i++) {
      const r = draw(DEMO);
      assert.equal(r.kind, 'CONVENIENCE');
      assert.equal(r.closesAt, null, '24 小時營業沒有關門時間');
    }
    // 附近只有一家跨午夜的餐廳（自訂店家來源）
    const places = [['R003', '飯桌日常', 'RESTAURANT', 25.02539, 121.56234, '11:00-02:00', []]];
    const only = service({ deps: { places }, now: new Date('2026-12-22T19:00:00Z') });  // 台北 2026-12-23 03:00
    const r = only.draw({ lat: 25.02539, lng: 121.56234 });
    assert.deepEqual([r.kind, r.tip], ['FALLBACK', TIP_NO_STORE]);
    only.setNow('2026-12-23 01:00');
    assert.equal(only.draw({ lat: 25.02539, lng: 121.56234 }).kind, 'RESTAURANT', '01:00 跨午夜還開著');
  });

  test('guest：餐廳的形狀：價格、內用外帶、關門時間（跨午夜顯示 02:00）、整理日期', () => {
    const places = [['R003', '飯桌日常', 'RESTAURANT', 25.02539, 121.56234, '11:00-02:00', []]];
    const { draw, deps } = service({ deps: { places } });
    const menu = Object.fromEntries(deps.repo.list('menu_items').filter(m => m.ref === 'R003').map(m => [m.name, m.price]));
    const r = draw({ lat: 25.02539, lng: 121.56234 });
    assert.deepEqual(Object.keys(r).sort(), KEYS);
    assert.deepEqual(
      [r.id, r.kind, r.category, r.categoryLabel, r.storeName, r.distanceMeters, r.closesAt, r.dineIn, r.takeout],
      [null, 'RESTAURANT', 'RICE', '飯類', '飯桌日常', 0, '02:00', true, false]);
    assert.equal(r.items.length, 1);
    assert.equal(r.price, menu[r.items[0]]);
    assert.deepEqual([r.priceRange, r.curatedOn, r.tip, r.menuNote], [null, '2026-12-22', null, null]);
  });

  test('guest：推測的店不顯示內用外帶與整理日期；推測或回報的菜附上提醒（DrawResponseTest）', () => {
    const places = [['R003', '飯桌日常', 'RESTAURANT', 25.02539, 121.56234, '11:00-02:00', []]];
    const at = { lat: 25.02539, lng: 121.56234 };
    const { draw, deps } = service({ deps: { places } });
    const ids = deps.repo.list('menu_items').filter(m => m.ref === 'R003').map(m => m.id);

    for (const id of ids) deps.repo.update('menu_items', 'id', id, { source: 'AI_GUESS' });
    let r = draw(at);
    assert.deepEqual([r.menuNote, r.curatedOn, r.dineIn], ['AI 推測，請向店家確認', null, true], '整理過的店、推測的菜');

    deps.repo.update('restaurants', 'ref', 'R003', { guessed: 'TRUE' });
    for (const id of ids) deps.repo.update('menu_items', 'id', id, { source: 'USER_REPORT' });
    r = draw(at);
    assert.deepEqual([r.menuNote, r.curatedOn, r.dineIn, r.takeout],
      ['使用者回報的菜色與價格，成分請向店家確認', null, null, null], '推測的店、回報確認的菜');
  });

  test('guest：超商的形狀：三樣品類、價格區間、24 小時為 null、有營業時間的顯示關門時間', () => {
    const places = [
      ['C001', '超商甲 示範門市', 'CONVENIENCE', 25.03534, 121.56391, 'ALWAYS', []],
      ['C9', '晚上會關的超商', 'CONVENIENCE', 24, 121, '07:00-23:00', []]
    ];
    const { draw, deps } = service({ deps: { places } });
    const rows = deps.repo.list('convenience_items');
    deps.repo.update('convenience_items', 'id', rows.find(x => x.slot === 'DRINK').id, { active: false });
    for (const row of rows.filter(x => x.slot === 'SIDE')) deps.repo.update('convenience_items', 'id', row.id, { curated_on: '2026-12-25' });
    const r = draw({ lat: 25.03534, lng: 121.56391 });
    assert.deepEqual(Object.keys(r).sort(), KEYS);
    assert.deepEqual([r.kind, r.category, r.categoryLabel, r.storeName, r.distanceMeters, r.closesAt],
      ['CONVENIENCE', 'CONVENIENCE', '超商', '超商甲 示範門市', 0, null]);
    assert.deepEqual([r.dineIn, r.takeout, r.price, r.tip, r.menuNote, r.id], [null, null, null, null, null, null]);
    assert.equal(r.items.length, 3);
    assert.match(r.priceRange, /^\d+~\d+$/);
    assert.equal(r.curatedOn, '2026-12-25');
    assert.equal(draw({ lat: 24, lng: 121 }).closesAt, '23:00');
  });

  test('guest：不寫任何資料（guest_writesNoDrawRecord）', () => {
    const { draw, deps } = service();
    const before = JSON.stringify(deps.repo.dump());
    draw(DEMO);
    draw();
    draw(FAR_AWAY);
    assert.equal(JSON.stringify(deps.repo.dump()), before);
  });

  test('guest：lat、lng 要一起給，而且要在範圍內的數字，否則 400', () => {
    const { draw } = service();
    const bad = [{ lat: 25 }, { lng: 121 }, { lat: 25, lng: null }, { lat: 91, lng: 121 }, { lat: -90.1, lng: 121 },
      { lat: 25, lng: 180.5 }, { lat: 25, lng: -181 }, { lat: '25.03', lng: 121.56 }, { lat: 25, lng: true }, { lat: {}, lng: 121 }];
    for (const body of bad) {
      const r = draw(body);
      assert.deepEqual([r.ok, r.code, r.status], [false, 'INVALID_BODY', 400], JSON.stringify(body));
    }
    assert.match(draw({ lat: 25 }).error, /一起給/);
    assert.equal(draw({ lat: 90, lng: -180 }).ok, true, '邊界值可以');
  });

  test('guest：同一個來源一分鐘內第 21 次回 429（guest_21stRequestInWindow_429）', () => {
    const { call } = createTestService();
    for (let i = 0; i < 20; i++) assert.equal(call('guestDraw', {}).ok, true, '第 ' + (i + 1) + ' 次');
    const r = call('guestDraw', DEMO);
    assert.deepEqual([r.ok, r.code, r.status, r.error], [false, 'RATE_LIMITED', 429, '請求太頻繁，請稍後再試']);
    assert.equal(call('guestDraw', {}).code, 'RATE_LIMITED', '被擋下之後還是擋');
    assert.equal(call('demoInfo').ok, true, '其他 action 不受影響');
  });

  test('guest：驗證失敗的請求也算次數（guest_errorsStillCountTowardLimit）', () => {
    const { call } = createTestService();
    for (let i = 0; i < 20; i++) assert.equal(call('guestDraw', { lat: 25 }).status, 400);
    assert.equal(call('guestDraw', DEMO).status, 429);
  });

  test('guest：一分鐘視窗過了就恢復；不同來源分開計數（guest_newWindow_allowedAgain）', () => {
    const { call, setNow } = createTestService();
    for (let i = 0; i < 20; i++) call('guestDraw', {});
    assert.equal(call('guestDraw', {}).status, 429);
    assert.equal(call('guestDraw', {}, { clientKey: 'other' }).ok, true, '另一個來源');
    setNow(new Date(Date.parse('2026-12-22T12:00:59+08:00')));   // 同一分鐘內
    assert.equal(call('guestDraw', {}).status, 429);
    setNow(new Date(Date.parse('2026-12-22T12:01:01+08:00')));
    assert.equal(call('guestDraw', {}).ok, true, '61 秒後是新的視窗');
  });

  test('guest：視窗從第一次請求起算，滿 60 秒那一刻就是新視窗', () => {
    const { call, setNow } = createTestService();
    const t0 = Date.parse('2026-12-22T12:00:00+08:00');
    for (let i = 0; i < 20; i++) call('guestDraw', {});
    setNow(new Date(t0 + 59999));
    assert.equal(call('guestDraw', {}).status, 429);
    setNow(new Date(t0 + 60000));
    assert.equal(call('guestDraw', {}).ok, true);
  });

  // 以下兩個測試用的計數器就是 js/demo-backend.js 的 createCounter（test-meal.mjs 以 vm 載入）
  test('guest：時鐘往回撥，舊視窗作廢，從撥到的時間重新計數（示範時鐘）', () => {
    const { call, setNow } = createTestService();
    for (let i = 0; i < 20; i++) call('guestDraw', {});
    assert.equal(call('guestDraw', {}).status, 429);
    setNow('2026-12-22 11:30');   // 撥回半小時前：舊視窗的開始時間在「未來」
    for (let i = 0; i < 20; i++) assert.equal(call('guestDraw', {}).ok, true, '往回撥後第 ' + (i + 1) + ' 次');
    assert.equal(call('guestDraw', {}).status, 429, '新視窗一樣是 20 次');
  });

  test('guest：時鐘往前撥超過一分鐘，視窗重開', () => {
    const { call, setNow } = createTestService();
    for (let i = 0; i < 20; i++) call('guestDraw', {});
    assert.equal(call('guestDraw', {}).status, 429);
    setNow('2026-12-23 03:00');   // 撥到隔天凌晨
    for (let i = 0; i < 20; i++) assert.equal(call('guestDraw', {}).ok, true, '往前撥後第 ' + (i + 1) + ' 次');
    assert.equal(call('guestDraw', {}).status, 429);
  });

  test('guest：沒注入計數器時不做頻率限制', () => {
    const { call } = createTestService({ deps: { counter: undefined } });
    for (let i = 0; i < 25; i++) assert.equal(call('guestDraw', {}).ok, true);
  });
};
