// 店家來源、營業時間、距離、示範資料
export default (test, { createTestService, assert, at }) => {
  test('place：營業時間含開門、關門前 30 分鐘不算營業', () => {
    const { ctx } = createTestService();
    const P = ctx.MealPlaces;
    const h = P.parseHours('11:00-21:00', []);
    assert.equal(P.isOpenAt(h, at('2026-12-22 10:59')), false);
    assert.equal(P.isOpenAt(h, at('2026-12-22 11:00')), true);
    assert.equal(P.isOpenAt(h, at('2026-12-22 20:30')), true);
    assert.equal(P.isOpenAt(h, at('2026-12-22 20:31')), false);
    assert.equal(P.closesAt(h, at('2026-12-22 12:00')), '21:00');
  });

  test('place：跨過午夜的時段，隔天凌晨仍算前一天的營業', () => {
    const { ctx } = createTestService();
    const P = ctx.MealPlaces;
    const h = P.parseHours('17:00-02:00', ['MONDAY']);
    assert.equal(P.isOpenAt(h, at('2026-12-22 01:00')), false, '星期二凌晨屬於星期一的時段，星期一公休');
    assert.equal(P.isOpenAt(h, at('2026-12-23 01:00')), true, '星期三凌晨屬於星期二的時段');
    assert.equal(P.isOpenAt(h, at('2026-12-23 01:31')), false);
    assert.equal(P.closesAt(h, at('2026-12-22 23:00')), '02:00');
  });

  test('place：公休日不營業，ALWAYS 一直營業', () => {
    const { ctx } = createTestService();
    const P = ctx.MealPlaces;
    assert.equal(P.isOpenAt(P.parseHours('11:00-21:00', ['TUESDAY']), at('2026-12-22 12:00')), false);
    const always = P.parseHours('ALWAYS', []);
    assert.equal(P.isOpenAt(always, at('2026-12-22 03:00')), true);
    assert.equal(P.closesAt(always, at('2026-12-22 03:00')), null);
  });

  test('place：營業時間格式不對、公休日拼錯都丟錯', () => {
    const { ctx } = createTestService();
    const P = ctx.MealPlaces;
    for (const bad of ['9:00-21:00', '11:00-9:00', '11:0-21:00', '24:00-02:00', '11:00-21:60', '11:00', '11:00-21:00-23:00']) {
      assert.throws(() => P.parseHours(bad, []), /營業時間格式/, bad);
    }
    assert.throws(() => P.parseHours('11:00-21:00', ['MON']), /公休日/);
    assert.throws(() => P.parseHours('11:00-21:00', ['monday']), /公休日/);
    assert.doesNotThrow(() => P.parseHours('09:00-21:00', ['MONDAY', 'SUNDAY']));
  });

  test('place：台北時間的日期界線', () => {
    const { ctx } = createTestService();
    const t = ctx.MealPlaces.taipei(at('2026-12-22 00:10'));
    assert.equal(t.ymd, '2026-12-22');
    assert.equal(t.dow, 2);
    assert.equal(t.dayStart, at('2026-12-22 00:00').getTime());
  });

  test('place：haversine 距離與範圍內的店', () => {
    const { service, ctx } = createTestService();
    const near = [...service.places.nearby(25.033, 121.5654, 800).map(p => p.ref)];
    assert.ok(near.includes('C001'));
    const r014 = service.places.byRef('R014');
    assert.equal(ctx.MealPlaces.meters(25.033, 121.5654, r014.lat, r014.lng), 2900);
    assert.ok(!near.includes('R014'), '拉麵橫丁在 2.9 公里外');
    assert.deepEqual(near, [...near].sort(), '依編號排序，結果可重現');
  });

  test('catalog：示範資料寫進餐廳、菜單、超商品類，只有這三張表', () => {
    const { deps } = createTestService();
    assert.deepEqual(Object.keys(deps.repo.dump()).sort(), ['convenience_items', 'menu_items', 'restaurants']);
    assert.equal(deps.repo.list('restaurants').length, 15);
    assert.equal(deps.repo.list('menu_items').length, 88);
    assert.equal(deps.repo.list('convenience_items').length, 15);
    const names = JSON.stringify(deps.repo.list('restaurants'));
    assert.ok(!names.includes('麵條研究所'), '店名不進資料表');
  });
};
