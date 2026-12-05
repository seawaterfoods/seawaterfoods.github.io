# JWT 登入流程

登入成功後，後端簽發一張 JWT（JSON Web Token）。之後每次請求都帶上這張 token，後端只要驗證簽章就知道「你是誰、是什麼角色」，不需要在伺服器上保存 session。

登入後點右上角的名字，可以看到目前 token 的 header、payload 與到期時間。

## 流程

```mermaid
sequenceDiagram
  autonumber
  participant B as 瀏覽器
  participant S as 後端 login
  participant DB as users 表
  B->>S: {action:"login", email, password}
  S->>DB: 依 email 找使用者
  S->>S: PBKDF2(password, salt) 與 pass_hash 比對
  S->>S: 簽發 JWT：HMAC-SHA256(secret, header.payload)
  S-->>B: {token, user, expiresIn: 7200}
  B->>B: token 存入 localStorage
  Note over B,S: 之後的每一次請求
  B->>S: {action:"myOrders", token}
  S->>S: 驗證簽章、檢查 exp
  S->>S: payload.sub → 使用者，payload.role → 角色
  S-->>B: 該使用者的訂單
```

Token 的結構：

```mermaid
flowchart LR
  H["Header<br/>{alg:HS256, typ:JWT}"] --> E1["base64url"]
  P["Payload<br/>{sub, role, name, iat, exp, jti}"] --> E2["base64url"]
  E1 & E2 --> SIG["HMAC-SHA256(secret, h.p)"]
  E1 --> T["h.p.signature"]
  E2 --> T
  SIG --> T
```

## 本站實作

**簽發**（`backend/core/jwt.js`）：

```js
function sign(payload, secret) {
  var head = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  var body = base64Url(JSON.stringify(payload));
  var sig  = base64Url(hmacSha256(secret, head + '.' + body));
  return head + '.' + body + '.' + sig;
}
```

**驗證**：先檢查演算法、再比對簽章、最後檢查到期時間。

```js
function verify(token, secret, nowSec) {
  var parts = token.split('.');
  if (decode(parts[0]).alg !== 'HS256') throw new Error('不支援的演算法');   // 擋 alg=none
  var expected = base64Url(hmacSha256(secret, parts[0] + '.' + parts[1]));
  if (!safeEqual(expected, parts[2])) throw new Error('簽章不符');          // 固定時間比較
  var payload = decode(parts[1]);
  if (payload.exp <= nowSec) throw new Error('已過期');
  return payload;
}
```

**Payload 內容**（`modules/auth.js`）：

```js
ShopJwt.sign({
  sub: user.id, role: user.role, name: user.name, email: user.email,
  iat: now, exp: now + 2 * 60 * 60,   // 2 小時
  jti: randomHex(12)                   // token 唯一 ID，可用於黑名單
}, deps.secret);
```

**金鑰保管**：GAS 端存在 Script Properties（`JWT_SECRET`），程式碼與 GitHub 上都看不到。Demo 模式則在瀏覽器隨機產生一組。

**前端**：token 放在 body 的 `token` 欄位（原因見「前端如何跨網域呼叫 GAS」）。收到 `UNAUTHORIZED` 時自動清除 token 並提示重新登入。

## Java 對照

Spring Boot 3 + Spring Security 6 + jjwt 0.12：

```java
@Component
public class JwtService {
    private final SecretKey key;
    private final Duration ttl = Duration.ofHours(2);

    public JwtService(@Value("${app.jwt.secret}") String secret) {   // 來自環境變數或 Vault
        this.key = Keys.hmacShaKeyFor(Decoders.BASE64.decode(secret));
    }

    public String issue(User user) {
        var now = Instant.now();
        return Jwts.builder()
                .subject(user.getId())
                .claim("role", user.getRole().name())
                .claim("name", user.getName())
                .id(UUID.randomUUID().toString())          // jti
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(ttl)))
                .signWith(key, Jwts.SIG.HS256)
                .compact();
    }

    public Claims verify(String token) {
        return Jwts.parser().verifyWith(key).build()      // 會檢查簽章與 exp，演算法不符直接丟例外
                .parseSignedClaims(token)
                .getPayload();
    }
}
```

每個請求經過 Filter 驗證 token，把身分放進 `SecurityContext`：

```java
@Component
@RequiredArgsConstructor
public class JwtAuthenticationFilter extends OncePerRequestFilter {
    private final JwtService jwtService;

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        var header = req.getHeader(HttpHeaders.AUTHORIZATION);
        if (header != null && header.startsWith("Bearer ")) {
            try {
                var claims = jwtService.verify(header.substring(7));
                var auth = new UsernamePasswordAuthenticationToken(
                        claims.getSubject(), null,
                        List.of(new SimpleGrantedAuthority("ROLE_" + claims.get("role", String.class))));
                SecurityContextHolder.getContext().setAuthentication(auth);
            } catch (JwtException e) {
                // 無效 token：不設定身分，交給後面的授權規則回 401
            }
        }
        chain.doFilter(req, res);
    }
}

@Bean
SecurityFilterChain filterChain(HttpSecurity http, JwtAuthenticationFilter jwtFilter) throws Exception {
    return http
            .csrf(AbstractHttpConfigurer::disable)
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a -> a
                    .requestMatchers("/api/auth/**", "/api/products/**").permitAll()
                    .requestMatchers("/api/admin/**").hasRole("ADMIN")
                    .anyRequest().authenticated())
            .addFilterBefore(jwtFilter, UsernamePasswordAuthenticationFilter.class)
            .build();
}
```

也可以直接用 Spring 官方的 Resource Server，少寫 Filter：

```java
http.oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()));
// 搭配 @Bean JwtDecoder：NimbusJwtDecoder.withSecretKey(key).build()
```

## 概念對照

| 本站 | Spring Security | 說明 |
|---|---|---|
| `ShopJwt.sign()` | `Jwts.builder()...compact()` | 簽發 |
| `ShopJwt.verify()` | `Jwts.parser().verifyWith(key)` | 驗簽與檢查 exp |
| `ctx.setAuthenticator()` | `OncePerRequestFilter` | 每個請求驗證身分 |
| `user` 參數傳進 handler | `SecurityContextHolder` / `@AuthenticationPrincipal` | 取得目前使用者 |
| body 的 `token` 欄位 | `Authorization: Bearer` header | GAS 限制，見傳輸篇 |
| Script Properties `JWT_SECRET` | 環境變數 / Vault / KMS | 金鑰不進版控 |
| `safeEqual()` | jjwt 內部處理 | 防 timing attack |
| 只接受 `HS256` | `verifyWith(key)` 綁定演算法 | 防 alg=none |

## 面試重點

- **JWT 和 Session 的差別**：Session 把狀態存在伺服器，靠 cookie 裡的 session id 查回來；JWT 把狀態放在 token 裡，伺服器只驗簽。JWT 適合多台伺服器或微服務（不用共享 session store），代價是**無法主動作廢**。
- **怎麼登出或撤銷 JWT？** 常見做法：1. access token 設短效期（15 分鐘～2 小時），搭配 refresh token；2. 把 `jti` 放進 Redis 黑名單直到原本的 exp；3. 使用者資料存一個 `token_version`，改密碼時遞增，驗證時比對。本站只做了前端刪除 token，屬於最簡化版本。
- **Payload 不是加密的**：base64url 誰都能解，所以不能放密碼、身分證號這類資料。要加密內容得用 JWE。
- **HS256 與 RS256**：HS256 簽發與驗證用同一把金鑰，適合單一服務；RS256 用私鑰簽、公鑰驗，適合多個服務驗證同一個認證中心簽發的 token（例如 Keycloak 這類認證中心簽發 token，各資源服務只需要公鑰就能驗證）。
- **token 存哪裡？** localStorage 方便但怕 XSS；HttpOnly + Secure + SameSite cookie 能擋 XSS 讀取，但要處理 CSRF。本站因為跨網域呼叫 GAS 無法使用 cookie，只能放 localStorage，並對所有輸出做跳脫降低 XSS 風險。
