# 密碼雜湊與登入防護

資料庫裡不存密碼，只存「加鹽後反覆雜湊」的結果。登入時用同樣的方式算一次，比對是否相同。另外加上登入失敗次數限制，擋暴力破解。

可以實際試試：用示範會員的 Email 故意輸錯密碼 5 次，第 6 次就算密碼正確也會被暫時鎖住。

## 流程

```mermaid
flowchart TB
  subgraph 註冊
    R1["使用者輸入密碼"] --> R2["產生隨機 salt（16 bytes）"]
    R2 --> R3["PBKDF2-HMAC-SHA256<br/>2000 次迭代"]
    R3 --> R4["存 pass_salt 與<br/>pass_hash = pbkdf2$2000$hex"]
  end
  subgraph 登入
    L1["輸入 email + 密碼"] --> L2{"失敗次數 ≥ 5？"}
    L2 -- 是 --> L3["429 請 5 分鐘後再試"]
    L2 -- 否 --> L4["取出 salt 與迭代次數<br/>重新計算雜湊"]
    L4 --> L5{"固定時間比較<br/>是否相同"}
    L5 -- 否 --> L6["失敗次數 +1<br/>回「Email 或密碼錯誤」"]
    L5 -- 是 --> L7["清除失敗次數<br/>簽發 JWT"]
  end
```

## 本站實作

```js
// backend/core/modules/auth.js
function hashPassword(password, salt, iterations) {
  iterations = iterations || ctx.config.pbkdf2Iterations;     // 2000
  return 'pbkdf2$' + iterations + '$' + ShopCrypto.pbkdf2Hex(password, salt, iterations);
}

function checkPassword(user, password) {
  var iterations = Number(user.pass_hash.split('$')[1]);       // 用「當時」的次數重算
  return ShopCrypto.safeEqual(hashPassword(password, user.pass_salt, iterations), user.pass_hash);
}
```

雜湊字串裡記錄迭代次數，日後要調高時，舊帳號仍能用舊次數驗證，登入成功後再重新雜湊升級。

**密碼規則**：8～64 字，必須同時包含英文與數字。

**登入失敗計數**：

```js
if (failCount(email) >= 5) throw ctx.error('TOO_MANY_REQUESTS', '登入失敗次數過多，請 5 分鐘後再試');
var user = ctx.find('users', 'email', email);
if (!user || !checkPassword(user, password)) {
  addFail(email);                                          // GAS：CacheService，5 分鐘後自動過期
  throw ctx.error('UNAUTHORIZED', 'Email 或密碼錯誤');      // 不透露是帳號還是密碼錯
}
```

**為什麼迭代次數只有 2000？** PBKDF2 是用純 JavaScript 實作（GAS 沒有原生 PBKDF2），GAS 的執行速度與 6 分鐘上限讓我選了一個示範用的數值。OWASP 2023 建議 PBKDF2-HMAC-SHA256 至少 600,000 次，正式系統應使用原生實作或 bcrypt / Argon2。

## Java 對照

Spring Security 直接提供 `PasswordEncoder`：

```java
@Bean
PasswordEncoder passwordEncoder() {
    // 預設 bcrypt，存成 {bcrypt}$2a$10$...，前綴標示演算法，可同時支援多種
    return PasswordEncoderFactories.createDelegatingPasswordEncoder();
}

@Service
@RequiredArgsConstructor
public class AuthService {
    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;
    private final LoginAttemptService attempts;

    @Transactional
    public AuthResponse register(RegisterRequest req) {
        if (userRepository.existsByEmail(req.email().toLowerCase())) {
            throw new ShopException(ErrorCode.CONFLICT, "此 Email 已註冊");
        }
        var user = User.member(req.email().toLowerCase(), req.name(), req.phone(),
                passwordEncoder.encode(req.password()));         // salt 由 bcrypt 自動產生並內含
        userRepository.save(user);                                // email 欄位要有唯一索引
        return new AuthResponse(jwtService.issue(user), UserDto.from(user));
    }

    public AuthResponse login(LoginRequest req) {
        var email = req.email().toLowerCase();
        if (attempts.isBlocked(email)) throw new ShopException(ErrorCode.TOO_MANY_REQUESTS, "請稍後再試");
        var user = userRepository.findByEmail(email)
                .filter(u -> passwordEncoder.matches(req.password(), u.getPasswordHash()))
                .orElseThrow(() -> {
                    attempts.fail(email);
                    return new ShopException(ErrorCode.UNAUTHORIZED, "Email 或密碼錯誤");
                });
        attempts.succeed(email);
        return new AuthResponse(jwtService.issue(user), UserDto.from(user));
    }
}
```

```java
// 輸入驗證
public record RegisterRequest(
        @NotBlank @Email @Size(max = 120) String email,
        @NotBlank @Size(min = 8, max = 64)
        @Pattern(regexp = "^(?=.*[A-Za-z])(?=.*\\d).+$", message = "需同時包含英文與數字") String password,
        @NotBlank @Size(max = 30) String name,
        @Pattern(regexp = "^09\\d{8}$") String phone) {}

// 失敗次數：Redis 計數 + TTL
@Service
@RequiredArgsConstructor
public class LoginAttemptService {
    private final StringRedisTemplate redis;
    public boolean isBlocked(String email) {
        var v = redis.opsForValue().get("login-fail:" + email);
        return v != null && Integer.parseInt(v) >= 5;
    }
    public void fail(String email) {
        var key = "login-fail:" + email;
        redis.opsForValue().increment(key);
        redis.expire(key, Duration.ofMinutes(5));
    }
    public void succeed(String email) { redis.delete("login-fail:" + email); }
}
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| PBKDF2（純 JS，2000 次） | `BCryptPasswordEncoder` / `Argon2PasswordEncoder` | 慢雜湊，抵抗暴力破解 |
| `pass_salt` 欄位 | bcrypt 內含 salt | 每個帳號不同 salt，防彩虹表 |
| `pbkdf2$2000$...` | `{bcrypt}$2a$10$...` | 雜湊字串自帶演算法與參數，可升級 |
| `safeEqual()` | `passwordEncoder.matches()` | 固定時間比較 |
| `ctx.text(..., {pattern})` | `@Valid` + `@Pattern` / `@Email` | 輸入驗證 |
| CacheService 計數 | Redis `INCR` + `EXPIRE` | 失敗次數限制 |
| 同一錯誤訊息 | 同上 | 防帳號列舉 |
| `withLock` + 檢查重複 | email 唯一索引 | 防同時註冊 |

## 面試重點

- **為什麼不用 SHA-256 直接雜湊？** SHA-256 設計得很快，GPU 每秒能算數十億次，洩漏後很容易被暴力破解。密碼要用「刻意變慢」的演算法：bcrypt、scrypt、Argon2、PBKDF2。
- **salt 的作用**：讓相同密碼產生不同雜湊，攻擊者無法用預先算好的彩虹表，也看不出哪些人用了同一組密碼。salt 不需要保密。
- **加密和雜湊的差別**：加密可以解回原文（需要金鑰），雜湊是單向的。密碼永遠不該「加密存放」，因為金鑰外洩就全部曝光。
- **帳號列舉**：登入、註冊、忘記密碼都要注意。本站登入回同一個訊息；註冊時「Email 已註冊」其實會洩漏，正式系統常改成「若此 Email 可用，會寄出驗證信」。
- **鎖帳號的副作用**：攻擊者可以故意輸錯讓別人被鎖（DoS）。可改成依 IP + 帳號計數、漸進式延遲，或加上 CAPTCHA。
