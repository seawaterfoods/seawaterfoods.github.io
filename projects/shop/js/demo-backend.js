/**
 * Demo 模式後端：在瀏覽器裡執行「和 GAS 完全相同」的 service 程式碼，
 * 只把外部依賴換成瀏覽器版本。
 *
 *   GAS                     Demo（本檔）
 *   ─────────────────────   ─────────────────────────────
 *   SheetRepo（Sheets）      LocalStorageRepo（localStorage）
 *   LockService              單執行緒，不需要鎖
 *   PropertiesService 金鑰   localStorage 隨機產生的金鑰
 *   MailApp                  只寫入 outbox，不真的寄信
 *   NVIDIA LLM               規則式客服（不能把 API Key 放在前端）
 *
 * Java 對照：同一個 OrderService，正式環境注入 JpaOrderRepository，
 *           測試時注入 InMemoryOrderRepository（介面 + 多個實作）。
 */
var DemoBackend = (function () {
  'use strict';

  var DB_KEY = 'swf_demo_db';
  var SECRET_KEY = 'swf_demo_secret';
  var DB_VERSION = 3; // 示範資料結構變動時遞增，舊資料會自動重建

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

  var cooldowns = {};
  var counters = {};

  /** 計數器（登入失敗次數等），GAS 版使用 CacheService */
  var counter = {
    get: function (key) {
      var c = counters[key];
      return c && c.until > Date.now() ? c.count : 0;
    },
    incr: function (key, ttlSec) {
      var c = counters[key];
      if (!c || c.until <= Date.now()) c = counters[key] = { count: 0, until: Date.now() + ttlSec * 1000 };
      return ++c.count;
    },
    clear: function (key) { delete counters[key]; }
  };

  function create() {
    var repo = LocalStorageRepo();
    var service = createShopService({
      repo: repo,
      randomHex: randomHex,
      secret: secret(),
      now: function () { return new Date(); },
      cooldown: function (key, seconds) {
        var now = Date.now();
        if (cooldowns[key] && cooldowns[key] > now) return false;
        cooldowns[key] = now + seconds * 1000;
        return true;
      },
      counter: counter,
      logError: function (e) { console.error('[demo backend]', e); }
    });
    if (repo.isEmpty()) service.seed();
    return service;
  }

  return { create: create };
})();
