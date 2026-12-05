/**
 * 海味鮮市 Service 核心：單一入口 + action 路由。
 *
 *   service.handle({ action: 'shopInfo', token: '...', ...參數 })
 *     → { ok: true, ...結果 } 或 { ok: false, code, status, error }
 *
 * 這份程式完全不知道自己跑在哪裡，所有外部能力都由 deps 注入：
 *   deps.repo      資料存取（GAS：Google Sheets；Demo：localStorage）
 *   deps.lock      互斥鎖（GAS：LockService；Demo：直接執行）
 *   deps.now       目前時間
 *   deps.randomHex 亂數
 *   deps.secret    JWT 簽章金鑰
 *   deps.mail / deps.llm / deps.telegramSend / deps.cooldown  外部整合（可省略）
 *
 * Java 對照：
 *   handle()            ≈ DispatcherServlet 依 URL 找 @RequestMapping
 *   ctx.route(...)      ≈ @PostMapping + @PreAuthorize
 *   ShopError           ≈ 自訂 Exception + @RestControllerAdvice 轉成錯誤回應
 *   deps                ≈ Spring 的依賴注入（建構子注入 Repository / Client）
 */
var ShopModules = ShopModules || [];

function ShopError(code, message, status) {
  this.name = 'ShopError';
  this.code = code;
  this.message = message;
  this.status = status || ({
    BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404,
    CONFLICT: 409, TOO_MANY_REQUESTS: 429, PAYMENT_DECLINED: 402
  })[code] || 500;
  this.isShopError = true;
}

function createShopService(deps) {
  'use strict';

  var config = {
    shippingFee: 160,        // 冷凍宅配運費
    freeShipping: 1500,      // 滿額免運
    maxQtyPerItem: 20,
    tokenTtlSec: 2 * 60 * 60,
    pbkdf2Iterations: 2000,
    storeName: '海味鮮市'
  };
  Object.keys(deps.config || {}).forEach(function (k) { config[k] = deps.config[k]; });

  var routes = {};
  var seeders = [];
  var subscribers = {};
  var authenticator = null;

  var ctx = {
    deps: deps,
    repo: deps.repo,
    config: config,

    /**
     * 註冊一個 action。
     * @param access 'public' | 'member' | 'admin'
     */
    route: function (action, access, handler) {
      if (routes[action]) throw new Error('重複註冊 action：' + action);
      routes[action] = { access: access, handler: handler };
    },
    onSeed: function (fn) { seeders.push(fn); },

    /**
     * 模組內部呼叫另一個 action（例如 AI 客服的工具呼叫下單）。
     * 不經過路由的權限檢查：呼叫端（工具層）必須自己確認身分與權限。
     */
    call: function (action, req, user, meta) {
      var route = routes[action];
      if (!route) throw new Error('未知的 action：' + action);
      return route.handler(req || {}, user || null, meta || {});
    },
    setAuthenticator: function (fn) { authenticator = fn; },

    /**
     * 領域事件：下單、付款、出貨後通知其他模組（寄信、客服…）。
     * 訂閱者失敗不影響主流程，只記錄錯誤。
     * Java 對照：ApplicationEventPublisher + @TransactionalEventListener(phase = AFTER_COMMIT)
     */
    subscribe: function (event, fn) { (subscribers[event] = subscribers[event] || []).push(fn); },
    publish: function (event, payload) {
      (subscribers[event] || []).forEach(function (fn) {
        try { fn(payload); } catch (e) { if (deps.logError) deps.logError(e, { event: event }); }
      });
    },

    error: function (code, message) { return new ShopError(code, message); },

    now: function () { return deps.now ? deps.now() : new Date(); },
    /** 台北時間字串 YYYY-MM-DD HH:mm:ss（Sheets 上好讀，也能直接字串排序） */
    nowText: function () {
      var d = new Date(ctx.now().getTime() + 8 * 3600 * 1000);
      return d.toISOString().replace('T', ' ').slice(0, 19);
    },
    randomHex: function (len) { return deps.randomHex(len); },
    withLock: function (fn) { return deps.lock ? deps.lock(fn) : fn(); },

    // ---------- 輸入驗證小工具（Java：Bean Validation @NotBlank @Size @Pattern） ----------
    text: function (v, field, opt) {
      opt = opt || {};
      var s = v == null ? '' : String(v).trim();
      if (!s && !opt.optional) throw ctx.error('BAD_REQUEST', field + '不可空白');
      if (s.length > (opt.max || 200)) throw ctx.error('BAD_REQUEST', field + '太長（上限 ' + (opt.max || 200) + ' 字）');
      if (s && opt.pattern && !opt.pattern.test(s)) throw ctx.error('BAD_REQUEST', field + '格式不正確');
      return s;
    },
    int: function (v, field, min, max) {
      var n = Number(v);
      if (!isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
        throw ctx.error('BAD_REQUEST', field + '必須是 ' + min + '～' + max + ' 的整數');
      }
      return n;
    },
    bool: function (v) { return v === true || v === 'TRUE' || v === 'true' || v === 1; },
    find: function (table, key, value) {
      var rows = ctx.repo.list(table);
      for (var i = 0; i < rows.length; i++) if (String(rows[i][key]) === String(value)) return rows[i];
      return null;
    }
  };

  ShopModules.forEach(function (register) { register(ctx); });

  /** 清空並寫入示範資料 */
  function seed() {
    var data = {};
    Object.keys(ShopSchema).forEach(function (t) { data[t] = []; });
    seeders.forEach(function (fn) { fn(data); });
    deps.repo.reset(data);
  }
  ctx.seed = seed;

  /**
   * 唯一入口
   * @param req  前端送來的 JSON（不可信）
   * @param meta 伺服器端附加的資訊（可信），例如 {trusted:true, channel:'telegram'}；前端無法設定
   */
  function handle(req, meta) {
    req = req || {};
    meta = meta || {};
    try {
      var route = routes[req.action];
      if (!route) throw ctx.error('NOT_FOUND', '未知的 action：' + req.action);

      var user = null;
      if (req.token && authenticator) user = authenticator(req.token, route.access !== 'public');
      if (route.access === 'member' && !user) throw ctx.error('UNAUTHORIZED', '請先登入');
      if (route.access === 'admin') {
        if (!user) throw ctx.error('UNAUTHORIZED', '請先登入');
        if (user.role !== 'admin') throw ctx.error('FORBIDDEN', '需要管理員權限');
      }

      var result = route.handler(req, user, meta) || {};
      result.ok = true;
      return result;
    } catch (e) {
      if (e && e.isShopError) return { ok: false, code: e.code, status: e.status, error: e.message };
      if (deps.logError) deps.logError(e, req);
      return { ok: false, code: 'INTERNAL', status: 500, error: '系統忙碌中，請稍後再試' };
    }
  }

  return {
    handle: handle,
    seed: seed,
    actions: function () { return Object.keys(routes).map(function (a) { return { action: a, access: routes[a].access }; }); },
    config: config
  };
}
