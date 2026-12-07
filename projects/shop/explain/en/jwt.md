# JWT login flow

After a successful login, the backend issues a JWT (JSON Web Token). Every later request carries it, and by checking the signature the backend knows who you are and what role you have, with no session stored on the server.

After logging in, click your name at the top right to see the current token's header, payload and expiry.

## Flow

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant S as Backend login
  participant DB as users table
  B->>S: {action:"login", email, password}
  S->>DB: Find the user by email
  S->>S: Compare PBKDF2(password, salt) with pass_hash
  S->>S: Sign the JWT: HMAC-SHA256(secret, header.payload)
  S-->>B: {token, user, expiresIn: 7200}
  B->>B: Save the token in localStorage
  Note over B,S: Every request after that
  B->>S: {action:"myOrders", token}
  S->>S: Verify signature, check exp
  S->>S: payload.sub → user, payload.role → role
  S-->>B: That user's orders
```

Token structure:

```mermaid
flowchart LR
  H["Header<br/>{alg:HS256, typ:JWT}"] --> E1["base64url"]
  P["Payload<br/>{sub, role, name, iat, exp, jti}"] --> E2["base64url"]
  E1 & E2 --> SIG["HMAC-SHA256(secret, h.p)"]
  E1 --> T["h.p.signature"]
  E2 --> T
  SIG --> T
```

## Implementation

**Signing** (`backend/core/jwt.js`):

```js
function sign(payload, secret) {
  var head = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  var body = base64Url(JSON.stringify(payload));
  var sig  = base64Url(hmacSha256(secret, head + '.' + body));
  return head + '.' + body + '.' + sig;
}
```

**Verifying:** check the algorithm, then the signature, then the expiry.

```js
function verify(token, secret, nowSec) {
  var parts = token.split('.');
  if (decode(parts[0]).alg !== 'HS256') throw new Error('Unsupported algorithm');   // blocks alg=none
  var expected = base64Url(hmacSha256(secret, parts[0] + '.' + parts[1]));
  if (!safeEqual(expected, parts[2])) throw new Error('Bad signature');           // constant-time compare
  var payload = decode(parts[1]);
  if (payload.exp <= nowSec) throw new Error('Expired');
  return payload;
}
```

**Payload contents** (`modules/auth.js`):

```js
ShopJwt.sign({
  sub: user.id, role: user.role, name: user.name, email: user.email,
  iat: now, exp: now + 2 * 60 * 60,   // 2 hours
  jti: randomHex(12)                   // unique token ID, usable for a denylist
}, deps.secret);
```

**Keeping the key safe:** in GAS it lives in Script Properties (`JWT_SECRET`), invisible in the code and on GitHub. Demo mode generates a random one in the browser.

**Frontend:** the token goes in the body's `token` field (see "How the frontend calls GAS across origins" for why). On `UNAUTHORIZED` the token is cleared and the user is asked to log in again.

## Java Equivalent

Spring Boot 3 + Spring Security 6 + jjwt 0.12:

```java
@Component
public class JwtService {
    private final SecretKey key;
    private final Duration ttl = Duration.ofHours(2);

    public JwtService(@Value("${app.jwt.secret}") String secret) {   // from an env var or Vault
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
        return Jwts.parser().verifyWith(key).build()      // checks signature and exp; wrong algorithm throws
                .parseSignedClaims(token)
                .getPayload();
    }
}
```

A filter verifies the token on each request and puts the identity in the `SecurityContext`:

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
                // invalid token: set no identity and let the authorization rules return 401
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

Or use Spring's own resource server and skip the custom filter:

```java
http.oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()));
// with @Bean JwtDecoder: NimbusJwtDecoder.withSecretKey(key).build()
```

## Concept Mapping

| This site | Spring Security | Notes |
|---|---|---|
| `ShopJwt.sign()` | `Jwts.builder()...compact()` | Issue |
| `ShopJwt.verify()` | `Jwts.parser().verifyWith(key)` | Verify signature and exp |
| `ctx.setAuthenticator()` | `OncePerRequestFilter` | Authenticate every request |
| `user` passed to handlers | `SecurityContextHolder` / `@AuthenticationPrincipal` | Get the current user |
| `token` field in the body | `Authorization: Bearer` header | A GAS limit; see the transport note |
| Script Properties `JWT_SECRET` | Env vars / Vault / KMS | Keys stay out of version control |
| `safeEqual()` | Handled inside jjwt | Prevents timing attacks |
| Only `HS256` accepted | `verifyWith(key)` pins the algorithm | Prevents alg=none |

## Interview Points

- **JWT vs. sessions:** sessions keep state on the server and look it up by a session ID cookie; a JWT carries the state and the server only checks the signature. JWTs suit multiple servers or microservices (no shared session store), at the cost of **not being revocable on demand**.
- **How do you log out or revoke a JWT?** Common approaches: 1. short-lived access tokens (15 minutes to 2 hours) plus refresh tokens; 2. put the `jti` in a Redis denylist until its original exp; 3. store a `token_version` on the user, bump it on password change, and compare during verification. This site only deletes the token in the frontend, the simplest version.
- **The payload isn't encrypted:** anyone can decode base64url, so never put passwords or ID numbers in it. Encrypted contents need JWE.
- **HS256 vs. RS256:** HS256 signs and verifies with one shared key, fine for a single service; RS256 signs with a private key and verifies with a public key, so many services can verify tokens from one identity provider (for example, Keycloak issues tokens and each resource service needs only the public key).
- **Where to keep the token?** localStorage is convenient but exposed to XSS; an HttpOnly + Secure + SameSite cookie blocks XSS reads but needs CSRF handling. Because this site calls GAS cross-origin it can't use cookies, so it uses localStorage and escapes all output to reduce XSS risk.
