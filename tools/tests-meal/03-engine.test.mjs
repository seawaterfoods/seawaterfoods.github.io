// 遊客抽選引擎（MealEngine）：營業時間、能抽的店、超商組合、保底、平均分布、可重現
// Java 對照：src/test/java/tw/mealdraw/draw/DrawEngineTest.java 的 guestUniform_*、drawCategory_*、convenienceCombo_* 等
export default (test, { createTestService, assert, at, seeded }) => {
  const plain = x => JSON.parse(JSON.stringify(x));
  const DEMO = { lat: 25.033, lng: 121.5654 };

  /** 自己組的小型資料（同 DrawEngineTest 的 fixture），規則看得比較清楚 */
  function fixture() {
    const { ctx } = createTestService();
    const P = ctx.MealPlaces;
    let nextId = 0;
    const f = { P, ctx, places: [], restaurants: {}, menus: {}, convenience: [] };
    f.restaurant = (ref, category, hours = 'ALWAYS', closed = []) => {
      f.places.push({ ref, name: '店' + ref, kind: 'RESTAURANT', lat: 25.033, lng: 121.5654, hours: P.parseHours(hours, closed) });
      f.restaurants[ref] = { ref, category, dineIn: true, takeout: true, curatedOn: '2026-12-01', guessed: false };
      return ref;
    };
    f.dish = (ref, price = 100) => {
      const m = { id: ++nextId, ref, name: '菜' + nextId, price, portion: 'MEDIUM', tags: [], vegan: false, source: 'CURATED' };
      (f.menus[ref] ||= []).push(m);
      return m;
    };
    f.store = (ref, hours = 'ALWAYS') => {
      f.places.push({ ref, name: '超商' + ref, kind: 'CONVENIENCE', lat: 25.034, lng: 121.566, hours: P.parseHours(hours, []) });
    };
    f.item = (slot, min, max, active = true) => {
      const i = { id: ++nextId, name: '品' + nextId, slot, priceMin: min, priceMax: max, tags: [], vegan: false, curatedOn: '2026-12-01', active };
      f.convenience.push(i);
      return i;
    };
    f.standardItems = () => {
      f.item('MAIN', 25, 40); f.item('MAIN', 50, 90);
      f.item('SIDE', 20, 35); f.item('SIDE', 30, 60);
      f.item('DRINK', 15, 25); f.item('DRINK', 30, 60);
    };
    f.engine = (random = seeded(42)) => ctx.MealEngine(random);
    f.draw = (now = at('2026-12-22 12:00'), engine = f.engine()) =>
      engine.drawStoreUniform(now, DEMO.lat, DEMO.lng, f.places, f.restaurants, f.menus, f.convenience);
    return f;
  }

  /** 用示範資料：拿到 service 內部的 ctx（catalog、places），照任務 4 的方式組出引擎的輸入 */
  function demo(opt = {}) {
    const t = createTestService(opt);
    let inner;
    t.ctx.MealModules.push(c => { inner = c; });
    try { t.ctx.createMealService(t.deps); } finally { t.ctx.MealModules.pop(); }
    const input = (lat = DEMO.lat, lng = DEMO.lng) => {
      const places = inner.places.nearby(lat, lng, t.ctx.MealEnums.DEFAULT_RADIUS);
      const refs = places.filter(p => p.kind === 'RESTAURANT').map(p => p.ref);
      const restaurantsByRef = inner.catalog.restaurantsByRef(refs);
      return { places, restaurantsByRef, menus: inner.catalog.menus(restaurantsByRef), items: inner.catalog.activeConvenience() };
    };
    const draw = (engine, now = at('2026-12-22 12:00')) => {
      const i = input();
      return engine.drawStoreUniform(now, DEMO.lat, DEMO.lng, i.places, i.restaurantsByRef, i.menus, i.items);
    };
    return { ...t, inner, input, draw, engine: (r = seeded(42)) => t.ctx.MealEngine(r) };
  }

  test('engine：沒營業的店、沒有菜單的餐廳都不會被抽到（guestUniform_skipsClosedAndMenuless）', () => {
    const f = fixture();
    const r1 = f.restaurant('R1', 'RICE', '09:00-21:00', f.P.DAYS);   // 每天公休
    f.dish(r1);
    f.restaurant('R2', 'NOODLE');                                       // 營業中但沒有菜單
    f.places.push({ ref: 'R3', name: '沒有資料', kind: 'RESTAURANT', lat: 25.033, lng: 121.5654, hours: f.P.parseHours('ALWAYS', []) });
    assert.equal(f.draw(), null);
    assert.equal(f.engine().drawStoreUniform(at('2026-12-22 12:00'), 25, 121.5, [], {}, {}, []), null, '附近沒有店');
  });

  test('engine：營業時間與公休日', () => {
    const f = fixture();
    f.dish(f.restaurant('R1', 'NOODLE', '11:00-21:00', ['TUESDAY']));
    f.dish(f.restaurant('R2', 'RICE', '11:00-14:00'));
    const engine = f.engine();
    for (let i = 0; i < 50; i++) assert.equal(f.draw(at('2026-12-22 12:00'), engine).place.ref, 'R2', '星期二 R1 公休');
    for (let i = 0; i < 50; i++) assert.equal(f.draw(at('2026-12-21 13:31'), engine).place.ref, 'R1', '星期一 13:31 已在 R2 關門前 30 分鐘內');
    assert.equal(f.draw(at('2026-12-22 10:59'), engine), null, '還沒開門');
  });

  test('engine：跨過午夜的店，隔天凌晨仍可抽，過了關門前 30 分鐘就不行', () => {
    const f = fixture();
    const night = f.dish(f.restaurant('R1', 'HOTPOT', '17:00-02:00'));
    const res = f.draw(at('2026-12-23 01:00'));
    assert.equal(res.kind, 'RESTAURANT');
    assert.equal(res.item.id, night.id);
    assert.equal(f.draw(at('2026-12-23 01:31')), null);
    assert.equal(f.draw(at('2026-12-22 16:59')), null);
  });

  test('engine：餐廳結果的形狀，距離從呼叫者的位置算', () => {
    const f = fixture();
    const d = f.dish(f.restaurant('R1', 'RICE'));
    const res = plain(f.draw());
    assert.deepEqual(Object.keys(res).sort(), ['category', 'distance', 'item', 'kind', 'place', 'restaurant']);
    assert.deepEqual([res.kind, res.category, res.distance, res.item.id, res.restaurant.ref], ['RESTAURANT', 'RICE', 0, d.id, 'R1']);
    const far = f.engine().drawStoreUniform(at('2026-12-22 12:00'), 25.043, 121.5654, f.places, f.restaurants, f.menus, f.convenience);
    assert.ok(far.distance >= 1000 && far.distance <= 1200, String(far.distance));
  });

  test('engine：超商結果是主食、配菜、飲料各一，價格是三格加總，停用的品類不會出現', () => {
    const f = fixture();
    f.store('C1');
    f.standardItems();
    const off = f.item('MAIN', 10, 10, false);
    const engine = f.engine();
    for (let i = 0; i < 200; i++) {
      const res = f.draw(undefined, engine);
      assert.equal(res.kind, 'CONVENIENCE');
      assert.equal(res.category, 'CONVENIENCE');
      assert.deepEqual([...res.items.map(x => x.slot)], ['MAIN', 'SIDE', 'DRINK']);
      assert.ok(res.items.every(x => x.active && x.id !== off.id));
      assert.equal(res.priceMin, res.items.reduce((n, x) => n + x.priceMin, 0));
      assert.equal(res.priceMax, res.items.reduce((n, x) => n + x.priceMax, 0));
    }
  });

  test('engine：超商要三格都有啟用的品類才抽，缺一格就只剩餐廳', () => {
    const f = fixture();
    f.store('C1');
    f.item('MAIN', 25, 40); f.item('SIDE', 20, 35); f.item('DRINK', 15, 25, false);
    assert.equal(f.draw(), null, '飲料格只有停用的品類');
    const d = f.dish(f.restaurant('R1', 'RICE'));
    const engine = f.engine();
    for (let i = 0; i < 50; i++) assert.equal(f.draw(undefined, engine).item.id, d.id);
  });

  test('engine：遊客不看價格與標籤，餐廳與超商都抽得到（guestUniform_ignoresBudgetAndAvoid）', () => {
    const f = fixture();
    const r = f.restaurant('R1', 'RICE');
    f.dish(r, 99999).tags = ['BEEF'];
    f.store('C1');
    f.standardItems();
    const engine = f.engine();
    const kinds = new Set();
    for (let i = 0; i < 200; i++) kinds.add(f.draw(undefined, engine).kind);
    assert.deepEqual([...kinds].sort(), ['CONVENIENCE', 'RESTAURANT']);
  });

  test('engine：每次抽取是 Math.floor(random() * n)，對應 Java 的 random.nextInt(n)', () => {
    const f = fixture();
    const a = f.dish(f.restaurant('R1', 'RICE'));
    const r2 = f.restaurant('R2', 'RICE');
    f.dish(r2);
    f.dish(r2);
    const last = f.dish(r2);
    assert.equal(f.draw(undefined, f.engine(() => 0)).item.id, a.id, 'random() 回 0：第一家的第一道');
    assert.equal(f.draw(undefined, f.engine(() => 0.9999)).item.id, last.id, 'random() 接近 1：最後一家的最後一道');
    const calls = [];
    const counting = () => { calls.push(1); return 0.5; };
    f.draw(undefined, f.engine(counting));
    assert.equal(calls.length, 2, '餐廳：抽店一次、抽菜一次');

    const c = fixture();
    c.store('C1');
    c.standardItems();
    calls.length = 0;
    c.draw(undefined, c.engine(counting));
    assert.equal(calls.length, 4, '超商：抽店一次，主食、配菜、飲料各一次');
    calls.length = 0;
    c.engine(counting).drawFallbackUniform(c.convenience);
    assert.equal(calls.length, 4, '保底組合齊全：三格各一次，再抽類別一次');
    calls.length = 0;
    c.engine(counting).drawFallbackUniform(c.convenience.filter(x => x.slot !== 'DRINK'));
    assert.equal(calls.length, 1, '保底缺一格：只抽類別一次');
  });

  test('engine：保底組合三格各一、類別不含超商；湊不出組合時只給類別（drawCategory_*、fallback_tooStrict_*）', () => {
    const f = fixture();
    f.standardItems();
    const engine = f.engine();
    const seen = new Set();
    for (let i = 0; i < 3000; i++) {
      const fb = engine.drawFallbackUniform(f.convenience);
      assert.deepEqual([...fb.items.map(x => x.slot)], ['MAIN', 'SIDE', 'DRINK']);
      assert.equal(fb.priceMax, fb.items.reduce((n, x) => n + x.priceMax, 0));
      seen.add(fb.category);
    }
    assert.equal(seen.size, 10, '10 個非超商類別都出現過');
    assert.ok(!seen.has('CONVENIENCE'));

    const empty = plain(engine.drawFallbackUniform(f.convenience.filter(x => x.slot !== 'SIDE')));
    assert.deepEqual(Object.keys(empty).sort(), ['category', 'items', 'priceMax', 'priceMin']);
    assert.deepEqual([empty.items, empty.priceMin, empty.priceMax], [[], null, null]);
    assert.notEqual(empty.category, 'CONVENIENCE');
    assert.equal(f.ctx.MealEngine.resultKey(empty), null);
  });

  test('engine：resultKey 照 Java 的格式，品類編號由小到大', () => {
    const f = fixture();
    const key = f.ctx.MealEngine.resultKey;
    assert.equal(key({ kind: 'RESTAURANT', place: { ref: 'R1' }, item: { id: 7 } }), 'R1:7');
    assert.equal(key({ kind: 'CONVENIENCE', place: { ref: 'C1' }, items: [{ id: 12 }, { id: 3 }, { id: 9 }] }), 'C1:3,9,12');
    assert.equal(key({ category: 'RICE', items: [{ id: '10' }, { id: '2' }, { id: 5 }] }), 'FALLBACK:2,5,10');
  });

  // R016、R018 在範圍內但沒有餐廳資料列（restaurantsByRef 查不到）；R017 約 2 公里，在 nearby() 就被排除
  test('engine（示範資料）：R016、R018 沒有餐廳資料、R017 在 1500 公尺外，都抽不到；停用飲料格後超商也抽不到', () => {
    const d = demo();
    const engine = d.engine();
    const near = d.input();
    const nearRefs = near.places.map(p => p.ref);
    assert.ok(nearRefs.includes('R016') && nearRefs.includes('R018') && !nearRefs.includes('R017'), nearRefs.join(','));
    assert.ok(!near.restaurantsByRef.R016 && !near.restaurantsByRef.R018, '沒有餐廳資料列');
    const refs = new Set();
    for (let i = 0; i < 500; i++) refs.add(d.draw(engine).place.ref);
    for (const r of ['R016', 'R017', 'R018']) assert.ok(!refs.has(r), r);
    assert.ok(refs.has('C001'), '超商抽得到');

    for (const row of d.deps.repo.list('convenience_items').filter(x => x.slot === 'DRINK')) {
      d.deps.repo.update('convenience_items', 'id', row.id, { active: false });
    }
    for (let i = 0; i < 300; i++) assert.equal(d.draw(engine).kind, 'RESTAURANT');
    const fb = engine.drawFallbackUniform(d.input().items);
    assert.equal(fb.items.length, 0, '保底也湊不出組合');
  });

  test('engine（示範資料）：凌晨 3 點只剩 24 小時的超商', () => {
    const d = demo();
    const engine = d.engine();
    for (let i = 0; i < 100; i++) assert.equal(d.draw(engine, at('2026-12-22 03:00')).kind, 'CONVENIENCE');
  });

  test('engine（示範資料）：多次抽選，每家能抽的店次數大致平均', () => {
    const d = demo();
    const engine = d.engine();
    const now = at('2026-12-22 12:00');
    const i = d.input();
    const open = i.places.filter(p => d.ctx.MealPlaces.isOpenAt(p.hours, now) &&
      (p.kind === 'CONVENIENCE' || (i.menus[p.ref] || []).length > 0)).map(p => p.ref);
    assert.ok(open.length >= 5, '示範廣場附近中午有好幾家能抽：' + open.join(','));
    const per = 400, n = open.length * per;
    const count = {};
    for (let k = 0; k < n; k++) {
      const ref = d.draw(engine, now).place.ref;
      count[ref] = (count[ref] || 0) + 1;
    }
    assert.deepEqual(Object.keys(count).sort(), [...open].sort(), '只會抽到能抽的店，而且每家都抽到過');
    for (const ref of open) {
      assert.ok(count[ref] > per * 0.75 && count[ref] < per * 1.25, `${ref} 抽到 ${count[ref]} 次，期望約 ${per}`);
    }
  });

  test('engine（示範資料）：同一個種子抽出同一串結果，換種子就不同', () => {
    const seq = seed => {
      const d = demo();
      const engine = d.engine(seeded(seed));
      const out = [];
      for (let i = 0; i < 30; i++) out.push(d.ctx.MealEngine.resultKey(d.draw(engine)));
      out.push(JSON.stringify(plain(engine.drawFallbackUniform(d.input().items))));
      return out;
    };
    assert.deepEqual(seq(7), seq(7));
    assert.notDeepEqual(seq(7), seq(8));
  });
};
