/**
 * 會員模組：註冊、登入、一鍵示範登入、目前使用者。
 *
 * - 密碼以 PBKDF2-HMAC-SHA256 + 隨機 salt 雜湊，格式：pbkdf2$<次數>$<hex>
 * - 登入成功簽發 JWT（HS256，2 小時），之後每次請求在 body 帶 token
 * - 連續登入失敗會暫時鎖定，降低暴力破解風險
 *
 * Java 對照：Spring Security 的 PasswordEncoder、AuthenticationManager、JwtAuthenticationFilter
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var PHONE = /^09\d{8}$/;
  var MAX_FAILS = 5;
  var LOCK_SEC = 5 * 60;

  // ---------- 密碼 ----------
  function hashPassword(password, salt, iterations) {
    iterations = iterations || ctx.config.pbkdf2Iterations;
    return 'pbkdf2$' + iterations + '$' + ShopCrypto.pbkdf2Hex(password, salt, iterations);
  }
  function checkPassword(user, password) {
    var parts = String(user.pass_hash).split('$');      // 次數存在雜湊字串裡，日後可逐步調高
    return ShopCrypto.safeEqual(hashPassword(password, user.pass_salt, Number(parts[1])), user.pass_hash);
  }
  function validatePassword(pw) {
    pw = String(pw || '');
    if (pw.length < 8 || pw.length > 64) throw ctx.error('BAD_REQUEST', '密碼長度需 8～64 字');
    if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw ctx.error('BAD_REQUEST', '密碼需同時包含英文字母與數字');
    return pw;
  }

  // ---------- Token ----------
  function nowSec() { return Math.floor(ctx.now().getTime() / 1000); }

  /**
   * Live 模式（config.readOnlyAdmin）沒有私密的管理員帳號：示範管理員的帳密寫在登入畫面上，
   * 所以一律降為唯讀的 demo-admin。驗證 token 時也再降一次，部署前簽出的舊 token 一樣只剩唯讀。
   */
  function effectiveRole(role) {
    return role === 'admin' && ctx.config.readOnlyAdmin ? 'demo-admin' : role;
  }

  function issueToken(user) {
    var iat = nowSec();
    return ShopJwt.sign({
      sub: user.id, role: effectiveRole(user.role), name: user.name, email: user.email,
      iat: iat, exp: iat + ctx.config.tokenTtlSec, jti: ctx.randomHex(12)
    }, ctx.deps.secret);
  }

  function userView(u) {
    return { id: u.id, email: u.email, name: u.name, phone: u.phone, role: effectiveRole(u.role) };
  }

  function authResult(user) {
    return { token: issueToken(user), user: userView(user), expiresIn: ctx.config.tokenTtlSec };
  }

  /**
   * 驗證 token，回傳精簡的使用者資訊。
   * strict=true（需要登入的 action）時，無效 token 直接回 401；
   * public action 帶了無效 token 則當作訪客。
   */
  ctx.setAuthenticator(function (token, strict) {
    try {
      var p = ShopJwt.verify(token, ctx.deps.secret, nowSec());
      return { id: p.sub, role: effectiveRole(p.role), name: p.name, email: p.email };
    } catch (e) {
      if (strict) throw ctx.error('UNAUTHORIZED', '登入已失效（' + e.message + '），請重新登入');
      return null;
    }
  });

  // ---------- 登入失敗計數 ----------
  function failCount(email) { return ctx.deps.counter ? ctx.deps.counter.get('login-fail:' + email) : 0; }
  function addFail(email) { if (ctx.deps.counter) ctx.deps.counter.incr('login-fail:' + email, LOCK_SEC); }
  function clearFail(email) { if (ctx.deps.counter) ctx.deps.counter.clear('login-fail:' + email); }

  // ---------- 示範資料 ----------
  ctx.onSeed(function (data) {
    var now = ctx.nowText();
    data.users = ShopSeed.accounts.map(function (a) {
      var salt = ctx.randomHex(32);
      return {
        id: a.id, email: a.email, name: a.name, phone: a.phone, role: a.role,
        pass_salt: salt, pass_hash: hashPassword(a.password, salt), created_at: now
      };
    });
  });

  // ---------- Actions ----------
  ctx.route('register', 'public', function (req) {
    var email = ctx.text(req.email, 'Email', { max: 120, pattern: EMAIL }).toLowerCase();
    var password = validatePassword(req.password);
    var name = ctx.text(req.name, '姓名', { max: 30 });
    var phone = ctx.text(req.phone, '手機', { pattern: PHONE });

    return ctx.withLock(function () {                 // 鎖住，避免同一 Email 同時註冊兩次
      if (ctx.find('users', 'email', email)) throw ctx.error('CONFLICT', '此 Email 已註冊');
      var salt = ctx.randomHex(32);
      var user = {
        id: 'U' + ctx.randomHex(10).toUpperCase(), email: email, name: name, phone: phone, role: 'member',
        pass_salt: salt, pass_hash: hashPassword(password, salt), created_at: ctx.nowText()
      };
      ctx.repo.insert('users', user);
      return authResult(user);
    });
  });

  ctx.route('login', 'public', function (req) {
    var email = ctx.text(req.email, 'Email', { max: 120 }).toLowerCase();
    var password = String(req.password || '');
    if (failCount(email) >= MAX_FAILS) {
      throw ctx.error('TOO_MANY_REQUESTS', '登入失敗次數過多，請 5 分鐘後再試');
    }
    var user = ctx.find('users', 'email', email);
    // 帳號不存在或密碼錯誤回同一個訊息，避免被用來探測哪些 Email 已註冊
    if (!user || !checkPassword(user, password)) {
      addFail(email);
      throw ctx.error('UNAUTHORIZED', 'Email 或密碼錯誤');
    }
    clearFail(email);
    return authResult(user);
  });

  /** 一鍵登入示範帳號（面試展示用，正式系統不會有這個 API） */
  ctx.route('demoLogin', 'public', function (req) {
    var account = ShopSeed.accounts.filter(function (a) { return a.role === req.role; })[0];
    if (!account) throw ctx.error('BAD_REQUEST', 'role 只能是 member 或 admin');
    var user = ctx.find('users', 'id', account.id);
    if (!user) throw ctx.error('NOT_FOUND', '示範帳號不存在，請先重置示範資料');
    return authResult(user);
  });

  ctx.route('me', 'member', function (req, user) {
    var u = ctx.find('users', 'id', user.id);
    if (!u) throw ctx.error('UNAUTHORIZED', '帳號不存在，請重新登入');
    return { user: userView(u) };
  });

  ctx.userView = userView;
});
