# 登入與 JWT

登入成功後，後端簽發一張 JWT（HS256，2 小時有效）。之後每次請求都帶上這張 token，後端驗證簽章與到期時間，就知道是誰、是一般使用者還是管理員，伺服器不用保存 session。

右上角「登入」選一個示範帳號，再點帳號名稱，可以看到目前 token 的 header、payload 與到期時間。示範帳號是 `user1`、`user2`（一般使用者）與 `admin`（管理員），密碼都寫在登入畫面上。

## 流程

```mermaid
sequenceDiagram
  autonumber
  participant B as 頁面
  participant S as service.handle
  participant DB as users 表
  B->>S: {action:"login", username, password}
  S->>DB: 依帳號找使用者
  alt 帳號存在
    S->>S: PBKDF2(password, salt) 與 pass_hash 比對
  else 帳號不存在
    S->>S: 拿固定的假雜湊比對一次（花的時間差不多）
  end
  S->>S: 失敗一律 INVALID_CREDENTIALS
  S->>S: 簽發 JWT：{sub, uid, role, iat, exp, jti}
  S-->>B: {token, role, username, expiresIn: 7200}
  B->>B: token 存進 localStorage（meal_token）
  Note over B,S: 之後的每一次請求
  B->>S: {action:"me", token}
  S->>S: 驗簽、檢查 exp、檢查 uid 與 role
  S-->>B: {user:{id, username, role}}
```

## 本站實作

**簽發**（`backend/core/modules/auth.js`）：時間經 `ctx.nowMs()`，測試可以把時鐘撥到 2 小時後驗證過期。

```js
function issue(user) {
  var iat = nowSec();
  return ShopJwt.sign({
    sub: user.username, uid: Number(user.id), role: user.role,
    iat: iat, exp: iat + ctx.config.tokenTtlSec, jti: ctx.randomHex(12)
  }, ctx.deps.secret);
}
```

**驗證**：簽章、到期時間由海味鮮市的 `ShopJwt.verify` 檢查（只接受 HS256，擋掉 `alg: none`；簽章用固定時間比較）。之後再確認 payload 內容合法。需要登入的 action 驗證失敗回 401；公開的 action 就當作沒登入。

```js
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
```

**登入時間差**：帳號不存在時也拿一組假雜湊比對一次。如果直接回錯誤，「帳號不存在」會比「密碼錯」快很多，從回應快慢就能猜出哪些帳號存在。錯誤訊息也不分兩種情況。

假雜湊直接寫成常數，不在第一次用到時才算。GAS 每次執行都會重建全域變數，如果是「第一次用到才算」，每次執行裡第一個查無帳號的登入都要跑兩次 PBKDF2（一次算假雜湊、一次比對），時間差又出現了。`matches()` 只會對輸入的密碼算一次雜湊，假雜湊的內容是什麼都無所謂，只要格式對、迭代次數一樣。

```js
var DUMMY = {
  salt: 'not-a-real-salt',
  hash: 'pbkdf2$' + ctx.config.pbkdf2Iterations + '$' + new Array(65).join('0')
};

ctx.route('login', 'public', function (req) {
  var username = String(req.username == null ? '' : req.username).trim();
  var password = String(req.password == null ? '' : req.password);
  if (!username || !password) throw ctx.bad('請輸入帳號與密碼');
  var found = ctx.find('users', 'username', username);
  var ok = matches(password, found ? found.pass_salt : DUMMY.salt, found ? found.pass_hash : DUMMY.hash);
  if (!found || !ok) throw ctx.error('INVALID_CREDENTIALS', '帳號或密碼錯誤');
  return { token: issue(found), role: found.role, username: found.username, expiresIn: ctx.config.tokenTtlSec };
});
```

測試 `tools/tests-meal/01-auth.test.mjs` 數密碼雜湊被呼叫的次數：在剛建立的 service 上，第一次登入就用不存在的帳號，接著再試帳號存在但密碼錯，兩種都只算一次。

帳號會先 `trim()` 去掉前後空白，`' user1 '` 也能登入。meal-draw 的 `LoginRequest` 只用 `@NotBlank` 檢查，不會去掉空白，前後有空白就找不到帳號。

**密碼雜湊**：用 `ShopCrypto` 的 PBKDF2（每個帳號一組隨機 salt）。meal-draw 用 BCrypt，這裡沿用海味鮮市已經寫好、能在瀏覽器與 GAS 執行的實作。

**前端**（`js/ui-auth.js`）：token 存在 localStorage 的 `meal_token`。頁面只用 `ShopJwt.decode` 解碼來顯示帳號與到期時間，不驗簽，權限判斷全部在後端。開頁時解不開、或 payload 沒有數字 `exp` 的 token 直接清掉，不讓壞掉的 token 讓頁面初始化出錯。收到 `UNAUTHENTICATED` 時自動清掉 token 並提示重新登入。

## Java 對照

meal-draw 用 jjwt 簽發與解析。沒設 `APP_JWT_SECRET` 時啟動時隨機產生金鑰，重啟後舊 token 失效（這裡的 Demo 則是把隨機金鑰存在 localStorage）：

```java
// meal-draw：src/main/java/tw/mealdraw/auth/JwtService.java（節錄）
public String issue(AppUser user) {
    Date now = new Date();
    return Jwts.builder()
            .subject(user.getUsername())
            .claim("uid", user.getId())
            .claim("role", user.getRole().name())
            .issuedAt(now)
            .expiration(new Date(now.getTime() + ttl.toMillis()))
            .signWith(key)
            .compact();
}

/** 無效、遭竄改或過期時丟 JwtException。 */
public CurrentUser parse(String token) {
    Claims c = Jwts.parser().verifyWith(key).build().parseSignedClaims(token).getPayload();
    try {
        return new CurrentUser(c.get("uid", Long.class), c.getSubject(),
                Role.valueOf(c.get("role", String.class)));
    } catch (IllegalArgumentException | NullPointerException e) {
        throw new JwtException("Invalid claims", e);
    }
}
```

每個請求先經過 Filter，把身分放進 `SecurityContext`；token 無效就清空，交給 entry point 回 401 `UNAUTHENTICATED`：

```java
// meal-draw：src/main/java/tw/mealdraw/auth/JwtAuthFilter.java（節錄）
String header = req.getHeader("Authorization");
if (header != null && header.startsWith("Bearer ")) {
    try {
        CurrentUser user = jwt.parse(header.substring(7));
        var auth = new UsernamePasswordAuthenticationToken(user, null,
                List.of(new SimpleGrantedAuthority("ROLE_" + user.role().name())));
        SecurityContextHolder.getContext().setAuthentication(auth);
    } catch (JwtException | IllegalArgumentException e) {
        SecurityContextHolder.clearContext(); // 交給 entry point 回 401
    }
}
chain.doFilter(req, res);
```

登入時的假雜湊，來自 QA 找到的問題（meal-draw commit `3ea222c`）。修正前帳號不存在會跳過 BCrypt，commit 訊息記錄的是約 4 ms 對上約 65 ms：

```java
// meal-draw：src/main/java/tw/mealdraw/auth/AuthController.java（節錄）
// 帳號不存在時拿來比對的雜湊，讓兩種失敗花的時間差不多，不能從快慢猜出帳號是否存在。
private final String dummyHash;

@PostMapping("/login")
public LoginResponse login(@Valid @RequestBody LoginRequest req) {
    AppUser found = users.findByUsername(req.username()).orElse(null);
    String hash = found != null ? found.getPasswordHash() : dummyHash;
    boolean ok = encoder.matches(req.password(), hash);
    if (found == null || !ok) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "Wrong username or password");
    }
    AppUser user = found;
    return new LoginResponse(jwt.issue(user), user.getRole());
}
```

對應的測試 `src/test/java/tw/mealdraw/auth/LoginTimingTest.java` 用一個會計數的 `PasswordEncoder`，斷言兩種失敗都只呼叫一次 `matches`。

## 概念對照

| 本站 | meal-draw | 說明 |
|---|---|---|
| `ShopJwt.sign()` | `Jwts.builder()...compact()` | 簽發 |
| `ShopJwt.verify()` + 檢查 uid、role | `JwtService.parse()` | 驗簽、檢查 exp 與內容 |
| `ctx.setAuthenticator()` | `JwtAuthFilter`（`OncePerRequestFilter`） | 每個請求驗證身分 |
| handler 的 `user` | `CurrentUser`（`@AuthenticationPrincipal`） | `{id, username, role}` |
| body 的 `token` 欄位 | `Authorization: Bearer` header | 這裡沒有 HTTP，放在 body |
| PBKDF2（`ShopCrypto`） | `BCryptPasswordEncoder` | 慢雜湊加 salt |
| 常數 `DUMMY` | `dummyHash` 欄位 | 防止從時間差猜帳號 |
| 帳號 `trim()` 後再找 | `@NotBlank`，不去空白 | 本站前後空白不影響登入 |
| `meal_demo_secret` | `APP_JWT_SECRET` 或隨機金鑰 | 簽章金鑰 |
| payload 多一個 `jti` | 沒有 `jti` | 這裡沿用海味鮮市的格式 |

## 面試重點

- **JWT 和 Session**：Session 把狀態存在伺服器，JWT 把身分放在 token 裡、伺服器只驗簽，適合多台伺服器。代價是發出去的 token 在到期前收不回來，所以效期要短（這裡是 2 小時），要提早作廢就得另外做黑名單（例如用 `jti`）。
- **Payload 不是加密**：base64url 誰都能解，點帳號名稱就看得到。不能放密碼或個資，這裡只放帳號、編號與角色。
- **帳號列舉**：登入失敗的訊息與花費時間都不能透露「這個帳號存在」。訊息統一很容易做到，時間差常被忽略；meal-draw 是 QA 時量到才修的。
- **前端解碼不等於授權**：前端解 token 只是為了顯示。任何人都能改 localStorage 裡的 token，改了簽章就對不上，後端會回 401。
- **時間注入**：簽發與驗證都用 `ctx.nowMs()`，測試把時鐘撥到 2 小時又 1 分鐘後，就能驗證過期。meal-draw 的 `JwtService` 用的是 `new Date()`，沒有走注入的 `Clock`。
