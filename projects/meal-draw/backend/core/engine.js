/**
 * 遊客抽選引擎：純邏輯，不碰資料表、不讀時間，亂數由外部注入。
 *
 *   var engine = MealEngine(ctx.random);
 *   engine.drawStoreUniform(now, lat, lng, places, restaurantsByRef, menus, convenienceItems)
 *     → 餐廳 {kind:'RESTAURANT', place, restaurant, item, distance, category}
 *       超商 {kind:'CONVENIENCE', place, items, priceMin, priceMax, distance, category:'CONVENIENCE'}
 *       附近沒有能抽的店 → null
 *   engine.drawFallbackUniform(convenienceItems) → {category, items, priceMin, priceMax}
 *   engine.drawCategoryUniform() → 'NOODLE' 之類的類別代碼（不含超商）
 *
 * 輸入的形狀照 ctx.catalog：places 是 ctx.places.nearby() 的結果，restaurantsByRef 是 {ref: restaurant}，
 * menus 是 {ref: [menuItem]}，convenienceItems 是 [convenienceItem]（停用的品類這裡會再濾一次）。
 *
 * 每一次抽取都是 pick(list) = list[Math.floor(random() * list.length)]，對應 Java 的 list.get(random.nextInt(n))。
 * 呼叫亂數的次數與順序和 Java 版相同：先抽店，餐廳再抽一道菜，超商依主食、配菜、飲料各抽一次。
 *
 * Java 對照：tw.mealdraw.draw.DrawEngine 的 drawStoreUniform、drawFallbackUniform、drawCategoryUniform、
 *           bySlot、convenienceResult，以及 FallbackPick.of、ConveniencePick.comboKey。
 *           會員用的加權抽選、份量偏好、預算、不吃的東西、近期不重複都沒搬。
 */
var MealEngine = function (random) {
  'use strict';

  var SLOTS = MealEnums.SLOTS;                 // MAIN、SIDE、DRINK，組合的順序固定
  var FOOD = MealEnums.FOOD_CATEGORIES;        // 非超商的 10 個類別

  /** Java：list.get(random.nextInt(list.size())) */
  function pick(list) {
    return list[Math.floor(random() * list.length)];
  }

  /** 依格子分組：{MAIN: [...], SIDE: [...], DRINK: [...]}；只收啟用中的品類 */
  function bySlot(items) {
    var map = {};
    SLOTS.forEach(function (s) { map[s] = []; });
    items.forEach(function (i) {
      if (i.active && map[i.slot]) map[i.slot].push(i);
    });
    return map;
  }

  /** 三格都至少有一個品類，超商才湊得出組合 */
  function ready(slots) {
    return SLOTS.every(function (s) { return slots[s].length > 0; });
  }

  /** 主食、配菜、飲料各平均抽一個 */
  function combo(slots) {
    return SLOTS.map(function (s) { return pick(slots[s]); });
  }

  function sum(items, field) {
    return items.reduce(function (n, i) { return n + i[field]; }, 0);
  }

  function convenienceResult(place, items, distance) {
    return {
      kind: 'CONVENIENCE', place: place, items: items,
      priceMin: sum(items, 'priceMin'), priceMax: sum(items, 'priceMax'),
      distance: distance, category: 'CONVENIENCE'
    };
  }

  /** 遊客保底的類別：從非超商的類別平均抽一個 */
  function drawCategoryUniform() {
    return pick(FOOD);
  }

  /** 遊客的保底：組合與類別都平均抽。湊不出組合時 items 為空、價格為 null */
  function drawFallbackUniform(convenienceItems) {
    var slots = bySlot(convenienceItems);
    var items = ready(slots) ? combo(slots) : [];
    var category = drawCategoryUniform();
    return {
      category: category, items: items,
      priceMin: items.length ? sum(items, 'priceMin') : null,
      priceMax: items.length ? sum(items, 'priceMax') : null
    };
  }

  /**
   * 遊客抽店：營業中的超商（三格都有啟用的品類），或營業中且有菜單的餐廳，平均抽一家。
   * 餐廳再從菜單平均抽一道；超商三格各抽一個。沒有能抽的店回傳 null。
   */
  function drawStoreUniform(now, lat, lng, places, restaurantsByRef, menus, convenienceItems) {
    var slots = bySlot(convenienceItems);
    var convenienceReady = ready(slots);
    var open = places.filter(function (p) {
      if (!MealPlaces.isOpenAt(p.hours, now)) return false;
      if (p.kind === 'CONVENIENCE') return convenienceReady;
      return !!restaurantsByRef[p.ref] && (menus[p.ref] || []).length > 0;
    });
    if (!open.length) return null;

    var p = pick(open);
    var distance = MealPlaces.meters(lat, lng, p.lat, p.lng);
    if (p.kind === 'CONVENIENCE') return convenienceResult(p, combo(slots), distance);
    var r = restaurantsByRef[p.ref];
    return {
      kind: 'RESTAURANT', place: p, restaurant: r, item: pick(menus[p.ref]),
      distance: distance, category: r.category
    };
  }

  return {
    drawStoreUniform: drawStoreUniform,
    drawFallbackUniform: drawFallbackUniform,
    drawCategoryUniform: drawCategoryUniform
  };
};

/**
 * 結果的識別字：餐廳是「店家編號:菜色編號」，超商組合是「店家編號:品類編號由小到大」，保底組合的店家編號是 FALLBACK。
 * Java 版拿它判斷「近期不重複」。遊客模式不存紀錄，用不到；保留以對照 Java 的 resultKey 格式（測試會驗證）。
 *
 * Java 對照：RestaurantPick.resultKey()、ConveniencePick.comboKey()、FallbackPick.resultKey()。
 */
MealEngine.FALLBACK_REF = 'FALLBACK';
MealEngine.resultKey = function (result) {
  if (result.kind === 'RESTAURANT') return result.place.ref + ':' + result.item.id;
  var ref = result.kind === 'CONVENIENCE' ? result.place.ref : MealEngine.FALLBACK_REF;
  if (!result.items.length) return null;
  return ref + ':' + result.items.map(function (i) { return Number(i.id); })
    .sort(function (a, b) { return a - b; }).join(',');
};
