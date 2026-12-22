/**
 * Demo 後端：在瀏覽器裡執行 backend/core 的同一份程式，只把外部依賴換成瀏覽器版本。
 *
 *   meal-draw（Spring Boot）            Demo（本檔）
 *   ─────────────────────────────────   ─────────────────────────────────
 *   JPA + H2                             LocalStorageRepo（localStorage）
 *   @Transactional + 列鎖                deps.lock 直接執行（瀏覽器單執行緒）
 *   Clock（Asia/Taipei）                 deps.now = 現在時間 + 示範時鐘偏移
 *   Random                               deps.random = Math.random
 *   GuestRateLimiter 的計數              deps.counter（記憶體）
 *   DemoCatalog                          資料是空的時候 service.seed()
 *
 * 部落格版只有遊客模式，沒有帳號，也就不需要 JWT 金鑰。
 *
 * Java 對照：同一個 GuestController，正式環境注入真的 Clock 與 Random，
 *           測試注入 DrawTestConfig 的 MutableClock 與固定種子的 Random。
 */
var DemoBackend = (function () {
  'use strict';

  var DB_KEY = 'meal_demo_db';
  var CLOCK_KEY = 'meal_clock_offset';
  var DB_VERSION = 2; // 資料表結構或 seed 形狀變動時遞增，舊資料會自動重建

  function LocalStorageRepo() {
    var db = null;
    try { db = JSON.parse(localStorage.getItem(DB_KEY) || 'null'); } catch (e) { db = null; }
    if (!db || db.version !== DB_VERSION) db = { version: DB_VERSION, tables: {}, empty: true };

    function save() { db.empty = false; localStorage.setItem(DB_KEY, JSON.stringify(db)); }
    function rows(table) { return db.tables[table] || (db.tables[table] = []); }
    function copy(o) { return JSON.parse(JSON.stringify(o)); }

    return {
      isEmpty: function () { return !!db.empty; },
      list: function (table) { return copy(rows(table)); },
      insert: function (table, row) { rows(table).push(copy(row)); save(); return copy(row); },
      update: function (table, key, id, patch) {
        var list = rows(table);
        for (var i = 0; i < list.length; i++) {
          if (String(list[i][key]) === String(id)) {
            Object.keys(patch).forEach(function (k) { list[i][k] = patch[k]; });
            save();
            return copy(list[i]);
          }
        }
        return null;
      },
      remove: function (table, key, id) {
        db.tables[table] = rows(table).filter(function (r) { return String(r[key]) !== String(id); });
        save();
      },
      reset: function (data) { db.tables = copy(data); save(); }
    };
  }

  /** 示範時鐘偏移（毫秒）。用來示範營業時間與跨日，0 代表現在 */
  function clockOffset() {
    var n = Number(localStorage.getItem(CLOCK_KEY));
    return isFinite(n) ? n : 0;
  }
  function now() { return new Date(Date.now() + clockOffset()); }
  /** 設定示範時鐘：傳 0 回到現在 */
  function setClockOffset(ms) {
    if (!ms) localStorage.removeItem(CLOCK_KEY);
    else localStorage.setItem(CLOCK_KEY, String(Math.round(ms)));
  }

  /**
   * 固定視窗計數器（遊客頻率限制），只放記憶體；重新整理頁面就歸零。
   * clock() 回傳毫秒。Demo 傳 deps.now 的時間（含示範時鐘偏移），和核心看到的時間一致；
   * tools/test-meal.mjs 用 vm 載入本檔，傳固定時鐘，測的是同一份程式（載入本檔不會碰 localStorage）。
   * 時鐘往前超過視窗：t >= until，視窗重開。
   * 示範時鐘往回撥：現在早於視窗開始，這個視窗也當作過期，免得被一個「未來的視窗」卡住。
   */
  function createCounter(clock) {
    var counters = {};
    function live(c, t) { return c && c.start <= t && t < c.until; }
    return {
      get: function (key) {
        var c = counters[key];
        return live(c, clock()) ? c.count : 0;
      },
      incr: function (key, ttlSec) {
        var t = clock();
        var c = counters[key];
        if (!live(c, t)) c = counters[key] = { count: 0, start: t, until: t + ttlSec * 1000 };
        return ++c.count;
      }
    };
  }
  var counter = createCounter(function () { return now().getTime(); });

  var service = null;

  function create() {
    // 早期有登入功能時留下的 key，部落格版已經用不到
    localStorage.removeItem('meal_token');
    localStorage.removeItem('meal_demo_secret');
    var repo = LocalStorageRepo();
    service = createMealService({
      repo: repo,
      lock: function (fn) { return fn(); },
      now: now,
      random: Math.random,
      counter: counter,
      logError: function (e) { console.error('[demo backend]', e); }
    });
    if (repo.isEmpty()) service.seed();
    return service;
  }

  /** 清掉示範資料並重建（餐廳、菜單、超商品類回到初始狀態） */
  function reset() {
    localStorage.removeItem(DB_KEY);
    return create();
  }

  return {
    create: create,
    reset: reset,
    service: function () { return service || create(); },
    now: now,
    clockOffset: clockOffset,
    setClockOffset: setClockOffset,
    createCounter: createCounter,
    CLOCK_KEY: CLOCK_KEY,
    DB_KEY: DB_KEY
  };
})();
