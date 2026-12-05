# 前端如何跨網域呼叫 GAS

前端在 `seawaterfoods.github.io`，後端在 `script.google.com`，屬於跨網域請求。這篇說明為什麼用 `text/plain` 送 JSON，以及 token 為什麼放在 body 而不是 header。

右上角的 **🛠 API** 會列出每一次請求的 request / response，可以邊操作邊看。

## 流程

```mermaid
sequenceDiagram
  participant B as 瀏覽器（github.io）
  participant G as script.google.com/exec
  participant U as script.googleusercontent.com
  Note over B: Content-Type: text/plain<br/>屬於「簡單請求」，不送 OPTIONS 預檢
  B->>G: POST body = JSON 字串
  G->>G: doPost(e) 執行，產生回應
  G-->>B: 302 Redirect
  B->>U: GET（瀏覽器自動跟隨）
  U-->>B: 200 JSON + Access-Control-Allow-Origin: *
```

如果改用 `Content-Type: application/json` 或自訂 `Authorization` header：

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant G as GAS
  B->>G: OPTIONS（CORS 預檢）
  G-->>B: 405，GAS 沒有 doOptions
  Note over B: 預檢失敗，真正的 POST 不會送出
```

## 本站實作

```js
// projects/shop/js/api.js（節錄）
function call(action, data) {
  var body = Object.assign({ action: action, requestId: newRequestId() }, data);
  var token = localStorage.getItem('swf_token');
  if (token) body.token = token;                    // JWT 放在 body

  return fetch(cfg.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // 簡單請求，不觸發預檢
    body: JSON.stringify(body),
    redirect: 'follow'                              // 跟隨 GAS 的 302
  }).then(function (r) { return r.json(); });
}
```

GAS 端：

```js
// backend/gas/main.js（節錄）
function doPost(e) {
  var req = JSON.parse(e.postData.contents);       // text/plain 一樣可以拿到原始字串
  var res = getService().handle(req);
  return ContentService.createTextOutput(JSON.stringify(res))
    .setMimeType(ContentService.MimeType.JSON);
}
```

**HTTP 狀態碼**：GAS 無法自訂回應狀態碼，永遠是 200，所以錯誤放在 body：`{ ok:false, code:'UNAUTHORIZED', status:401 }`。前端依 `ok` 判斷成功與否。

## Java 對照

Spring Boot 沒有 GAS 的限制，可以用標準做法：JSON body + `Authorization: Bearer` header + CORS 設定。

```java
@Configuration
public class WebConfig {
    @Bean
    CorsConfigurationSource corsConfigurationSource() {
        var config = new CorsConfiguration();
        config.setAllowedOrigins(List.of("https://seawaterfoods.github.io"));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("Authorization", "Content-Type", "Idempotency-Key"));
        config.setMaxAge(3600L);                           // 預檢結果快取一小時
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
                .cors(Customizer.withDefaults())           // 讓 Spring Security 處理 OPTIONS 預檢
                .csrf(csrf -> csrf.disable())              // 純 API + Bearer token，不使用 cookie
                .build();
    }
}
```

```java
// 回應使用正確的 HTTP 狀態碼
@PostMapping("/api/orders")
public ResponseEntity<OrderDto> create(@Valid @RequestBody CreateOrderRequest req,
                                       @RequestHeader("Idempotency-Key") String key) {
    var order = orderService.create(req, key);
    return ResponseEntity.status(HttpStatus.CREATED).body(order);
}
```

## 概念對照

| 本站（GAS） | Spring Boot | 原因 |
|---|---|---|
| `Content-Type: text/plain` | `application/json` | GAS 無法回應 OPTIONS 預檢 |
| token 放在 body | `Authorization: Bearer xxx` | 自訂 header 會觸發預檢 |
| `{ ok, code, status }` 在 body | HTTP 狀態碼 + Problem Details（RFC 7807） | GAS 永遠回 200 |
| GAS 回應自動帶 `Access-Control-Allow-Origin: *` | `CorsConfigurationSource` 指定白名單 | 正式環境應限制來源 |
| `requestId` 欄位 | `X-Request-Id` / `Idempotency-Key` header | 追蹤與冪等 |

## 面試重點

- **什麼是 CORS 簡單請求？** 方法是 GET / HEAD / POST，且 Content-Type 只能是 `text/plain`、`multipart/form-data`、`application/x-www-form-urlencoded`，也沒有自訂 header。符合條件時瀏覽器不送預檢。
- **CORS 不是安全機制的全部**：CORS 是瀏覽器保護使用者的機制，curl 或後端程式不受限制。真正的存取控制要靠身分驗證與授權（本站用 JWT + 角色）。
- **這是取捨，不是最佳實踐**：本站為了用免費的 GAS 才這樣做。在 Spring Boot 中我會用標準的 Bearer header、正確的狀態碼，並把 CORS 來源限制在白名單。
- **可追問**：「CSRF 要不要處理？」本站 token 存在 localStorage、由 JS 主動放進 body，瀏覽器不會自動帶上，所以沒有 CSRF 風險；代價是 XSS 時 token 可能被讀走。改用 HttpOnly cookie 可防 XSS 讀取，但就要處理 CSRF（SameSite、CSRF token）。
