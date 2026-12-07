# How the frontend calls GAS across origins

The frontend is on `seawaterfoods.github.io` and the backend is on `script.google.com`, so every call is cross-origin. This note explains why JSON is sent as `text/plain`, and why the token goes in the body instead of a header.

**🛠 API** at the top right lists every request and response, so you can watch as you click around.

## Flow

```mermaid
sequenceDiagram
  participant B as Browser (github.io)
  participant G as script.google.com/exec
  participant U as script.googleusercontent.com
  Note over B: Content-Type: text/plain<br/>is a "simple request", so no OPTIONS preflight
  B->>G: POST body = JSON string
  G->>G: doPost(e) runs and builds the response
  G-->>B: 302 Redirect
  B->>U: GET (followed automatically)
  U-->>B: 200 JSON + Access-Control-Allow-Origin: *
```

With `Content-Type: application/json` or a custom `Authorization` header instead:

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as GAS
  B->>G: OPTIONS (CORS preflight)
  G-->>B: 405, GAS has no doOptions
  Note over B: Preflight failed, the real POST is never sent
```

## Implementation

```js
// projects/shop/js/api.js (excerpt)
function call(action, data) {
  var body = Object.assign({ action: action, requestId: newRequestId() }, data);
  var token = localStorage.getItem('swf_token');
  if (token) body.token = token;                    // JWT goes in the body

  return fetch(cfg.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // simple request, no preflight
    body: JSON.stringify(body),
    redirect: 'follow'                              // follow GAS's 302
  }).then(function (r) { return r.json(); });
}
```

On the GAS side:

```js
// backend/gas/main.js (excerpt)
function doPost(e) {
  var req = JSON.parse(e.postData.contents);       // text/plain still gives the raw string
  var res = getService().handle(req);
  return ContentService.createTextOutput(JSON.stringify(res))
    .setMimeType(ContentService.MimeType.JSON);
}
```

**HTTP status codes:** GAS can't set a response status; it's always 200. So errors go in the body: `{ ok:false, code:'UNAUTHORIZED', status:401 }`, and the frontend checks `ok`.

## Java Equivalent

Spring Boot doesn't have these limits, so it can use the standard approach: a JSON body, an `Authorization: Bearer` header, and CORS configuration.

```java
@Configuration
public class WebConfig {
    @Bean
    CorsConfigurationSource corsConfigurationSource() {
        var config = new CorsConfiguration();
        config.setAllowedOrigins(List.of("https://seawaterfoods.github.io"));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("Authorization", "Content-Type", "Idempotency-Key"));
        config.setMaxAge(3600L);                           // cache preflight results for an hour
        var source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", config);
        return source;
    }
}

@Configuration
@EnableWebSecurity
public class SecurityConfig {
    @Bean
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        return http
                .cors(Customizer.withDefaults())           // let Spring Security answer OPTIONS preflights
                .csrf(csrf -> csrf.disable())              // pure API + bearer token, no cookies
                .build();
    }
}
```

```java
// Responses use proper HTTP status codes
@PostMapping("/api/orders")
public ResponseEntity<OrderDto> create(@Valid @RequestBody CreateOrderRequest req,
                                       @RequestHeader("Idempotency-Key") String key) {
    var order = orderService.create(req, key);
    return ResponseEntity.status(HttpStatus.CREATED).body(order);
}
```

## Concept Mapping

| This site (GAS) | Spring Boot | Why |
|---|---|---|
| `Content-Type: text/plain` | `application/json` | GAS can't answer an OPTIONS preflight |
| Token in the body | `Authorization: Bearer xxx` | Custom headers trigger a preflight |
| `{ ok, code, status }` in the body | HTTP status + Problem Details (RFC 7807) | GAS always returns 200 |
| GAS adds `Access-Control-Allow-Origin: *` automatically | `CorsConfigurationSource` with an allowlist | Production should restrict origins |
| `requestId` field | `X-Request-Id` / `Idempotency-Key` header | Tracing and idempotency |

## Interview Points

- **What is a CORS simple request?** The method is GET / HEAD / POST, Content-Type is only `text/plain`, `multipart/form-data` or `application/x-www-form-urlencoded`, and there are no custom headers. Then the browser skips the preflight.
- **CORS isn't the whole security story:** it's a browser mechanism that protects users; curl and server code ignore it. Real access control comes from authentication and authorization (JWT + roles here).
- **This is a trade-off, not best practice:** it's done this way to use free GAS hosting. In Spring Boot I'd use a standard bearer header, proper status codes, and an allowlist of CORS origins.
- **Follow-up question:** "Do you need CSRF protection?" Here the token is in localStorage and JS puts it in the body explicitly; the browser never attaches it automatically, so there's no CSRF risk. The cost is that an XSS bug could read the token. An HttpOnly cookie blocks that, but then you need CSRF defenses (SameSite, CSRF tokens).
