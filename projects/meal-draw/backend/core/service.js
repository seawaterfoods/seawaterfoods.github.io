/**
 * 吃什麼抽抽樂 Service 核心：單一入口 + action 路由。架構和海味鮮市相同。
 *
 *   service.handle({ action: 'draw', token: '...', lat: 25.033, lng: 121.5654 })
 *     → { ok: true, ...結果 } 或 { ok: false, code, status, error }
 *
 * 這份程式不知道自己跑在哪裡，所有外部能力都由 deps 注入：
 *   deps.repo       資料存取（Demo：localStorage；測試：記憶體）
 *   deps.lock       互斥鎖（同一個人同時抽選時依序處理）
 *   deps.now        目前時間（測試注入固定時間，驗證營業時間與日期界線）
 *   deps.random     0～1 的亂數（測試注入固定種子，抽選結果可重現）
 *   deps.randomHex  安全亂數（密碼 salt、JWT jti）
 *   deps.secret     JWT 簽章金鑰
 *   deps.counter    計數器（遊客頻率限制）
 *   deps.logError   錯誤紀錄
 *
 * Java 對照：
 *   handle()          ≈ DispatcherServlet 依 URL 找 @RequestMapping
 *   ctx.route(...)    ≈ @PostMapping + SecurityConfig 的 requestMatchers(...).hasRole(...)
 *   MealError         ≈ ApiException + ProblemHandlers（RFC 7807 錯誤回應，帶 code）
 *   deps              ≈ 建構子注入 Repository、Clock、Random
 */
var MealModules = MealModules || [];

var MEAL_STATUS = {
  INVALID_BODY: 400, INVALID_PARAM: 400, INVALID_CREDENTIALS: 401, UNAUTHENTICATED: 401, FORBIDDEN: 403,
  NOT_FOUND: 404, INVALID_STATE: 409, NOT_REPORTABLE: 409, ALREADY_REPORTED: 409, NO_PENDING_QUESTION: 409,
  NO_CANDIDATE: 422, DAILY_LIMIT: 429, RATE_LIMITED: 429
};

function MealError(code, message, status) {
  this.name = 'MealError';
  this.code = code;
  this.message = message;
  this.status = status || MEAL_STATUS[code] || 500;
  this.isMealError = true;
}

function createMealService(deps) {
  'use strict';

  var config = {
    tokenTtlSec: 2 * 60 * 60,
    pbkdf2Iterations: 2000
  };
  Object.keys(deps.config || {}).forEach(function (k) { config[k] = deps.config[k]; });

  var routes = Object.create(null);   // 沒有原型：action 名稱 constructor / toString 不會找到內建方法
  var seeders = [];
  var authenticator = null;
  var places = MealPlaces.source(deps.places || MealSeed.places);

  var ctx = {
    deps: deps,
    repo: deps.repo,
    config: config,
    places: places,

    /**
     * 註冊一個 action。
     * @param access 'public' | 'user'（登入即可，含管理員）| 'admin'
     */
    route: function (action, access, handler) {
      if (routes[action]) throw new Error('重複註冊 action：' + action);
      routes[action] = { access: access, handler: handler };
    },
    onSeed: function (fn) { seeders.push(fn); },
    /** 模組內部呼叫另一個 action，不經過權限檢查 */
    call: function (action, req, user, meta) {
      var route = routes[action];
      if (!route) throw new Error('未知的 action：' + action);
      return route.handler(req || {}, user || null, meta || {});
    },
    setAuthenticator: function (fn) { authenticator = fn; },

    error: function (code, message, status) { return new MealError(code, message, status); },

    // ---------- 時間與亂數 ----------
    now: function () { return deps.now ? deps.now() : new Date(); },
    nowMs: function () { return ctx.now().getTime(); },
    /** 台北時間的今天 YYYY-MM-DD */
    today: function () { return MealPlaces.taipei(ctx.now()).ymd; },
    random: function () { return deps.random ? deps.random() : Math.random(); },
    randomHex: function (len) { return deps.randomHex(len); },
    withLock: function (fn) { return deps.lock ? deps.lock(fn) : fn(); },

    // ---------- 資料存取小工具 ----------
    find: function (table, key, value) {
      var rows = ctx.repo.list(table);
      for (var i = 0; i < rows.length; i++) if (String(rows[i][key]) === String(value)) return rows[i];
      return null;
    },
    where: function (table, key, value) {
      return ctx.repo.list(table).filter(function (r) { return String(r[key]) === String(value); });
    },
    /** 自動遞增編號（目前最大值 + 1）。在鎖裡呼叫才不會重複 */
    nextId: function (table) {
      var max = 0, key = MealKeys[table];
      ctx.repo.list(table).forEach(function (r) { max = Math.max(max, Number(r[key]) || 0); });
      return max + 1;
    },
    bool: function (v) { return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1'; },
    /** 集合欄位：存成 'BEEF,PORK'，讀回陣列 */
    list: function (v) {
      if (Array.isArray(v)) return v.slice();
      return String(v == null ? '' : v).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    },
    json: function (v, fallback) {
      if (v == null || v === '') return fallback;
      if (typeof v === 'object') return v;
      try { return JSON.parse(v); } catch (e) { return fallback; }
    },

    // ---------- 輸入驗證（Java：Bean Validation） ----------
    bad: function (message) { return ctx.error('INVALID_BODY', message); },
    int: function (v, field, min, max) {
      var n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
        throw ctx.bad(field + ' 必須是 ' + min + '～' + max + ' 的整數');
      }
      return n;
    },
    text: function (v, field, max) {
      var s = v == null ? '' : String(v).trim();
      if (!s) throw ctx.bad(field + ' 不可空白');
      if (s.length > max) throw ctx.bad(field + ' 太長（上限 ' + max + ' 字）');
      return s;
    },
    oneOf: function (v, list, field) {
      if (list.indexOf(v) < 0) throw ctx.bad(field + ' 不是可用的選項：' + v);
      return v;
    },
    /** 選填的代碼集合：每個值都要在清單內，重複的去掉 */
    setOf: function (v, list, field) {
      if (v == null) return [];
      if (!Array.isArray(v)) throw ctx.bad(field + ' 必須是陣列');
      var out = [];
      v.forEach(function (x) {
        ctx.oneOf(x, list, field);
        if (out.indexOf(x) < 0) out.push(x);
      });
      return out;
    }
  };

  MealModules.forEach(function (register) { register(ctx); });

  /** 清空並寫入示範資料 */
  function seed() {
    var data = {};
    Object.keys(MealSchema).forEach(function (t) { data[t] = []; });
    seeders.forEach(function (fn) { fn(data); });
    deps.repo.reset(data);
  }

  var SECRET_FIELDS = { password: 1, token: 1 };
  function redactRequest(req) {
    var out = {};
    Object.keys(req || {}).forEach(function (k) { out[k] = SECRET_FIELDS[k] ? '[已移除]' : req[k]; });
    return out;
  }

  /**
   * 唯一入口
   * @param req  前端送來的 JSON（不可信）
   * @param meta 伺服器端附加的資訊（可信），例如遊客頻率限制用的 clientKey；前端無法設定
   */
  function handle(req, meta) {
    req = req || {};
    meta = meta || {};
    try {
      var route = routes[req.action];
      if (!route) throw ctx.error('NOT_FOUND', '未知的 action：' + req.action);

      var user = null;
      if (req.token && authenticator) user = authenticator(req.token, route.access !== 'public');
      if (route.access !== 'public' && !user) throw ctx.error('UNAUTHENTICATED', '請先登入');
      if (route.access === 'admin' && user.role !== 'ADMIN') throw ctx.error('FORBIDDEN', '需要管理員權限');

      var result = route.handler(req, user, meta) || {};
      result.ok = true;
      return result;
    } catch (e) {
      if (e && e.isMealError) return { ok: false, code: e.code, status: e.status, error: e.message };
      if (deps.logError) deps.logError(e, redactRequest(req));
      return { ok: false, code: 'INTERNAL_ERROR', status: 500, error: '系統忙碌中，請稍後再試' };
    }
  }

  return {
    handle: handle,
    seed: seed,
    /** 背景排程：依店名推測待補菜單（Java 版是 @Scheduled 每 15 秒一批） */
    guessPending: function () { return ctx.guessPending ? ctx.guessPending() : 0; },
    actions: function () { return Object.keys(routes).map(function (a) { return { action: a, access: routes[a].access }; }); },
    config: config,
    places: places
  };
}
