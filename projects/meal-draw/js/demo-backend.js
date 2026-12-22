/**
 * Demo 後端：在瀏覽器裡執行 backend/core 的同一份程式，只把外部依賴換成瀏覽器版本。
 *
 *   meal-draw（Spring Boot）            Demo（本檔）
 *   ─────────────────────────────────   ─────────────────────────────────
 *   JPA + H2                             LocalStorageRepo（localStorage）
 *   @Transactional(readOnly = true)      遊客抽選只讀資料表，不需要鎖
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

  /** 版本相符，而且每張資料表都是陣列，才沿用；內容被改壞（例如缺 tables）就當成沒有資料，重新 seed */
  function usable(db) {
    if (!db || db.version !== DB_VERSION || !db.tables || typeof db.tables !== 'object') return false;
    return Object.keys(MealSchema).every(function (t) { return Array.isArray(db.tables[t]); });
  }

  /**
   * 整個資料庫放在記憶體的 db，每次寫入再整份存回 localStorage。
   * 讀不到（被封鎖）或內容不是 JSON 就當成沒有資料；寫不進去（被封鎖、空間滿了）只記警告，
   * 記憶體裡的資料照用，抽籤不受影響，只是重新整理頁面後要重新 seed。
   */
  function LocalStorageRepo() {
    var db = null;
    try { db = JSON.parse(localStorage.getItem(DB_KEY) || 'null'); } catch (e) { db = null; }
    if (!usable(db)) db = { version: DB_VERSION, tables: {}, empty: true };

    function save() {
      db.empty = false;
      try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) {
        console.warn('[demo backend] 示範資料無法寫入瀏覽器儲存空間，這次只放在記憶體', e);
      }
    }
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

  var MAX_CLOCK_OFFSET = 400 * 86400000; // 最多撥前後 400 天；超過的值（例如被改成 1e300）會讓時間變成 Invalid Date

  /** 示範時鐘偏移（毫秒）。用來示範營業時間與跨日，0 代表現在；讀不到或超出範圍也當成 0 */
  function clockOffset() {
    var n;
    try { n = Number(localStorage.getItem(CLOCK_KEY)); } catch (e) { return 0; }
    return isFinite(n) && Math.abs(n) <= MAX_CLOCK_OFFSET ? n : 0;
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
    // 早期有登入功能時留下的 key，部落格版已經用不到；儲存空間被封鎖時清不掉也沒關係
    try {
      localStorage.removeItem('meal_token');
      localStorage.removeItem('meal_demo_secret');
    } catch (e) { /* 被封鎖時示範資料只放在記憶體，見 LocalStorageRepo */ }
    var repo = LocalStorageRepo();
    var created = createMealService({
      repo: repo,
      now: now,
      random: Math.random,
      counter: counter,
      logError: function (e) { console.error('[demo backend]', e); }
    });
    // 儲存空間寫不進去不會丟例外（save() 已接住）；seed 若因為其他原因失敗，service 維持 null，下一次請求整個重建
    if (repo.isEmpty()) created.seed();
    service = created;
    return service;
  }

  /** 清掉示範資料並重建（餐廳、菜單、超商品類回到初始狀態）。儲存空間被封鎖時 removeItem 會丟例外，由呼叫端提示 */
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
    MAX_CLOCK_OFFSET: MAX_CLOCK_OFFSET,
    createCounter: createCounter,
    CLOCK_KEY: CLOCK_KEY,
    DB_KEY: DB_KEY
  };
})();
