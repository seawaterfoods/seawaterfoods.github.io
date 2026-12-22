/**
 * Demo 後端：在瀏覽器裡執行 backend/core 的同一份程式，只把外部依賴換成瀏覽器版本。
 *
 *   meal-draw（Spring Boot）            Demo（本檔）
 *   ─────────────────────────────────   ─────────────────────────────────
 *   JPA + H2                             LocalStorageRepo（localStorage）
 *   @Transactional + 列鎖                deps.lock 直接執行（瀏覽器單執行緒）
 *   Clock（Asia/Taipei）                 deps.now = 現在時間 + 示範時鐘偏移
 *   Random                               deps.random = Math.random
 *   APP_JWT_SECRET 或啟動時隨機金鑰      localStorage 裡隨機產生的金鑰
 *   DemoAccounts、DemoCatalog            資料是空的時候 service.seed()
 *
 * Java 對照：同一個 DrawService，正式環境注入真的 Clock 與 Random，
 *           測試注入 DrawTestConfig 的 MutableClock 與固定種子的 Random。
 */
var DemoBackend = (function () {
  'use strict';

  var DB_KEY = 'meal_demo_db';
  var SECRET_KEY = 'meal_demo_secret';
  var CLOCK_KEY = 'meal_clock_offset';
  var DB_VERSION = 1; // 資料表結構或 seed 形狀變動時遞增，舊資料會自動重建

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

  function randomHex(len) {
    var bytes = new Uint8Array(Math.ceil(len / 2));
    crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('').slice(0, len);
  }

  function secret() {
    var s = localStorage.getItem(SECRET_KEY);
    if (!s) { s = randomHex(64); localStorage.setItem(SECRET_KEY, s); }
    return s;
  }

  /** 示範時鐘偏移（毫秒）。用來示範營業時間與跨日，0 代表現在 */
  function clockOffset() {
    var n = Number(localStorage.getItem(CLOCK_KEY));
    return isFinite(n) ? n : 0;
  }
  function now() { return new Date(Date.now() + clockOffset()); }

  /** 計數器（遊客頻率限制），只放記憶體；重新整理頁面就歸零 */
  var counters = {};
  var counter = {
    get: function (key) {
      var c = counters[key];
      return c && c.until > now().getTime() ? c.count : 0;
    },
    incr: function (key, ttlSec) {
      var t = now().getTime();
      var c = counters[key];
      if (!c || c.until <= t) c = counters[key] = { count: 0, until: t + ttlSec * 1000 };
      return ++c.count;
    }
  };

  var service = null;

  function create() {
    var repo = LocalStorageRepo();
    service = createMealService({
      repo: repo,
      lock: function (fn) { return fn(); },
      now: now,
      random: Math.random,
      randomHex: randomHex,
      secret: secret(),
      counter: counter,
      logError: function (e) { console.error('[demo backend]', e); }
    });
    if (repo.isEmpty()) service.seed();
    return service;
  }

  /** 清掉示範資料並重建（帳號、餐廳、菜單、超商品類回到初始狀態，抽選紀錄清空） */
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
    CLOCK_KEY: CLOCK_KEY,
    DB_KEY: DB_KEY
  };
})();
