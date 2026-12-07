# Password hashing and login protection

The database never stores passwords, only the result of salting and hashing them many times. At login the same calculation runs again and the results are compared. A limit on failed logins blocks brute-force attempts.

Try it: enter the sample member's email with a wrong password 5 times. On the 6th try you're locked out briefly even with the right password.

## Flow

```mermaid
flowchart TB
  subgraph Sign up
    R1["User enters a password"] --> R2["Generate a random salt (16 bytes)"]
    R2 --> R3["PBKDF2-HMAC-SHA256<br/>2000 iterations"]
    R3 --> R4["Store pass_salt and<br/>pass_hash = pbkdf2$2000$hex"]
  end
  subgraph Log in
    L1["Enter email + password"] --> L2{"Failures ≥ 5?"}
    L2 -- yes --> L3["429 try again in 5 minutes"]
    L2 -- no --> L4["Read salt and iteration count<br/>recompute the hash"]
    L4 --> L5{"Constant-time compare<br/>equal?"}
    L5 -- no --> L6["Failures +1<br/>'Wrong email or password'"]
    L5 -- yes --> L7["Clear failures<br/>issue a JWT"]
  end
```

## Implementation

```js
// backend/core/modules/auth.js
function hashPassword(password, salt, iterations) {
  iterations = iterations || ctx.config.pbkdf2Iterations;     // 2000
  return 'pbkdf2$' + iterations + '$' + ShopCrypto.pbkdf2Hex(password, salt, iterations);
}

function checkPassword(user, password) {
  var iterations = Number(user.pass_hash.split('$')[1]);       // recompute with the count used back then
  return ShopCrypto.safeEqual(hashPassword(password, user.pass_salt, iterations), user.pass_hash);
}
```

The hash string records its iteration count. When the count is raised later, old accounts still verify with their old count and can be re-hashed after a successful login.

**Password rules:** 8–64 characters, with both letters and numbers.

**Counting failed logins:**

```js
if (failCount(email) >= 5) throw ctx.error('TOO_MANY_REQUESTS', 'Too many failed logins. Try again in 5 minutes.');
var user = ctx.find('users', 'email', email);
if (!user || !checkPassword(user, password)) {
  addFail(email);                                          // GAS: CacheService, expires after 5 minutes
  throw ctx.error('UNAUTHORIZED', 'Wrong email or password');   // never say which one was wrong
}
```

**Why only 2000 iterations?** PBKDF2 is implemented in plain JavaScript (GAS has no native PBKDF2), and GAS's speed and 6-minute limit led to a demo-friendly number. OWASP (2023) recommends at least 600,000 iterations for PBKDF2-HMAC-SHA256; a real system should use a native implementation or bcrypt / Argon2.

## Java Equivalent

Spring Security provides `PasswordEncoder` out of the box:

```java
@Bean
PasswordEncoder passwordEncoder() {
    // bcrypt by default, stored as {bcrypt}$2a$10$...; the prefix names the algorithm so several can coexist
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
            throw new ShopException(ErrorCode.CONFLICT, "This email is already registered");
        }
        var user = User.member(req.email().toLowerCase(), req.name(), req.phone(),
                passwordEncoder.encode(req.password()));         // bcrypt generates and embeds the salt
        userRepository.save(user);                                // email needs a unique index
        return new AuthResponse(jwtService.issue(user), UserDto.from(user));
    }

    public AuthResponse login(LoginRequest req) {
        var email = req.email().toLowerCase();
        if (attempts.isBlocked(email)) throw new ShopException(ErrorCode.TOO_MANY_REQUESTS, "Try again later");
        var user = userRepository.findByEmail(email)
                .filter(u -> passwordEncoder.matches(req.password(), u.getPasswordHash()))
                .orElseThrow(() -> {
                    attempts.fail(email);
                    return new ShopException(ErrorCode.UNAUTHORIZED, "Wrong email or password");
                });
        attempts.succeed(email);
        return new AuthResponse(jwtService.issue(user), UserDto.from(user));
    }
}
```

```java
// Input validation
public record RegisterRequest(
        @NotBlank @Email @Size(max = 120) String email,
        @NotBlank @Size(min = 8, max = 64)
        @Pattern(regexp = "^(?=.*[A-Za-z])(?=.*\\d).+$", message = "Must include letters and numbers") String password,
        @NotBlank @Size(max = 30) String name,
        @Pattern(regexp = "^09\\d{8}$") String phone) {}

// Failure counting: a Redis counter + TTL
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

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| PBKDF2 (plain JS, 2000 iterations) | `BCryptPasswordEncoder` / `Argon2PasswordEncoder` | Slow hashing resists brute force |
| `pass_salt` column | Salt embedded in bcrypt | A different salt per account defeats rainbow tables |
| `pbkdf2$2000$...` | `{bcrypt}$2a$10$...` | The hash string carries algorithm and parameters, so it can be upgraded |
| `safeEqual()` | `passwordEncoder.matches()` | Constant-time comparison |
| `ctx.text(..., {pattern})` | `@Valid` + `@Pattern` / `@Email` | Input validation |
| CacheService counter | Redis `INCR` + `EXPIRE` | Failed-login limit |
| One error message | Same | Prevents account enumeration |
| `withLock` + duplicate check | Unique index on email | Prevents simultaneous sign-ups |

## Interview Points

- **Why not just SHA-256?** SHA-256 is designed to be fast; a GPU computes billions per second, so leaked hashes crack easily. Passwords need deliberately slow algorithms: bcrypt, scrypt, Argon2, PBKDF2.
- **What salt does:** the same password produces different hashes, so precomputed rainbow tables don't work and you can't see who shares a password. Salt doesn't need to be secret.
- **Encryption vs. hashing:** encryption can be reversed (with the key); hashing is one-way. Passwords should never be stored encrypted, because a leaked key exposes them all.
- **Account enumeration:** watch login, sign-up and password reset. Login here returns one message; sign-up's "email already registered" does leak, so real systems often say "if this email is available, we've sent a verification email".
- **The downside of lockouts:** an attacker can deliberately fail logins to lock others out (DoS). Count per IP + account, add progressive delays, or add a CAPTCHA.
