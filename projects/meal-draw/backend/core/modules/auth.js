/**
 * 登入：示範帳號、PBKDF2 密碼雜湊、JWT（HS256，2 小時）。
 *
 * - 帳號不存在時也拿一個假的雜湊比對一次，兩種失敗花的時間差不多，
 *   不能從回應快慢猜出帳號是否存在（meal-draw 的 QA 抓到的問題，commit 3ea222c）。
 * - 錯誤訊息不分「帳號不存在」或「密碼錯」，一律 INVALID_CREDENTIALS。
 *
 * Java 對照：AuthController、JwtService（jjwt）、JwtAuthFilter、DemoAccounts、BCryptPasswordEncoder。
 */
var MealModules = MealModules || [];
MealModules.push(function (ctx) {
  function hashPassword(password, salt, iterations) {
    iterations = iterations || ctx.config.pbkdf2Iterations;
    return 'pbkdf2$' + iterations + '$' + ShopCrypto.pbkdf2Hex(password, salt, iterations);
  }
  function matches(password, salt, stored) {
    var iterations = Number(String(stored).split('$')[1]) || ctx.config.pbkdf2Iterations;
    return ShopCrypto.safeEqual(hashPassword(password, salt, iterations), String(stored));
  }

  // 帳號不存在時拿來比對的雜湊：直接寫成常數，不用先算。
  // matches() 只會呼叫一次 hashPassword，所以帳號存在或不存在都只跑一次 PBKDF2。
  // （GAS 每次執行都會重建全域，若改成「第一次用到才算」，第一次查無帳號會跑兩次，防護就失效了）
  var DUMMY = {
    salt: 'not-a-real-salt',
    hash: 'pbkdf2$' + ctx.config.pbkdf2Iterations + '$' + new Array(65).join('0')
  };

  function nowSec() { return Math.floor(ctx.nowMs() / 1000); }

  function issue(user) {
    var iat = nowSec();
    return ShopJwt.sign({
      sub: user.username, uid: Number(user.id), role: user.role,
      iat: iat, exp: iat + ctx.config.tokenTtlSec, jti: ctx.randomHex(12)
    }, ctx.deps.secret);
  }

  /** 驗證 token：失敗時，需要登入的 action 回 401；公開的 action 當作沒登入 */
  ctx.setAuthenticator(function (token, required) {
    try {
      var p = ShopJwt.verify(token, ctx.deps.secret, nowSec());
      if (typeof p.uid !== 'number' || (p.role !== 'USER' && p.role !== 'ADMIN')) throw new Error('內容不合法');
      return { id: p.uid, username: p.sub, role: p.role };
    } catch (e) {
      if (required) throw ctx.error('UNAUTHENTICATED', '登入已失效，請重新登入');
      return null;
    }
  });

  ctx.onSeed(function (data) {
    MealSeed.accounts.forEach(function (a, i) {
      var salt = ctx.randomHex(32);
      data.users.push({ id: i + 1, username: a[0], role: a[2], pass_salt: salt, pass_hash: hashPassword(a[1], salt) });
    });
  });

  ctx.route('login', 'public', function (req) {
    var username = String(req.username == null ? '' : req.username).trim();
    var password = String(req.password == null ? '' : req.password);
    if (!username || !password) throw ctx.bad('請輸入帳號與密碼');
    var found = ctx.find('users', 'username', username);
    var ok = matches(password, found ? found.pass_salt : DUMMY.salt, found ? found.pass_hash : DUMMY.hash);
    if (!found || !ok) throw ctx.error('INVALID_CREDENTIALS', '帳號或密碼錯誤');
    return { token: issue(found), role: found.role, username: found.username, expiresIn: ctx.config.tokenTtlSec };
  });

  ctx.route('me', 'user', function (req, user) {
    return { user: user };
  });

  /** 頁面需要的公開資訊：示範地點、示範帳號、代碼表 */
  ctx.route('demoInfo', 'public', function () {
    return {
      location: MealSeed.location,
      accounts: MealSeed.accounts.map(function (a) { return { username: a[0], password: a[1], role: a[2] }; }),
      enums: {
        categories: MealEnums.CATEGORIES, tags: MealEnums.TAGS, portions: MealEnums.PORTIONS,
        transports: MealEnums.TRANSPORTS, slots: MealEnums.SLOTS, tastes: MealEnums.TASTES,
        budgets: MealEnums.BUDGETS, labels: MealEnums.label, radius: MealEnums.radius,
        defaultRadius: MealEnums.DEFAULT_RADIUS
      }
    };
  });
});
