# 角色權限（RBAC）

本站有三種身分：訪客、一般會員（`member`）、管理員（`admin`）。每個 action 註冊時就宣告需要的權限，由單一入口統一檢查，handler 裡不用再寫一次。

另外還有「資料層級」的權限：會員只能看自己的訂單，這要在 handler 裡依擁有者判斷。

## 流程

```mermaid
flowchart TB
  A["請求 {action, token}"] --> B{"路由表查 access"}
  B -- public --> P["直接執行<br/>（有合法 token 就帶入 user）"]
  B -- member --> C{"token 有效？"}
  C -- 否 --> E401["401 請先登入"]
  C -- 是 --> M["執行 handler(req, user)"]
  B -- admin --> D{"token 有效？"}
  D -- 否 --> E401
  D -- 是 --> F{"role === admin？"}
  F -- 否 --> E403["403 需要管理員權限"]
  F -- 是 --> M
  M --> O{"資料屬於這個 user？<br/>（例：查訂單）"}
  O -- 否 --> E404["404 查無訂單"]
  O -- 是 --> OK["回傳資料"]
```

## 本站實作

宣告式權限：

```js
ctx.route('shopInfo',         'public', handler);   // 任何人
ctx.route('myOrders',         'member', handler);   // 需登入
ctx.route('adminSetStatus',   'admin',  handler);   // 需管理員
```

統一檢查（`backend/core/service.js`）：

```js
var user = req.token ? authenticator(req.token, route.access !== 'public') : null;
if (route.access === 'member' && !user) throw ctx.error('UNAUTHORIZED', '請先登入');
if (route.access === 'admin' || route.access === 'admin-write') {
  if (!user) throw ctx.error('UNAUTHORIZED', '請先登入');
  if (!ctx.isAdmin(user)) throw ctx.error('FORBIDDEN', '需要管理員權限');          // admin 或 demo-admin
  if (route.access === 'admin-write' && !ctx.isFullAdmin(user)) throw ctx.error('FORBIDDEN', 'Live 示範管理員為唯讀，不能修改資料');
}
```

資料層級權限（物件擁有者檢查）：

```js
// 會員只能取消自己的訂單
if (order.user_id !== user.id && user.role !== 'admin') {
  throw ctx.error('NOT_FOUND', '查無此訂單');   // 回 404 而不是 403，不透露訂單是否存在
}
```

**前端只負責「隱藏」，後端負責「擋」**：一般會員看不到後台按鈕，但就算直接用 API 呼叫 `adminOrders`，後端也會回 403。可以在 🛠 API 紀錄裡看到。

角色資訊來自 JWT 的 `role` claim。示範資料中只有 `admin@seawater.example` 是管理員；註冊的新帳號一律是 `member`，不能從前端指定角色。

**Live 模式的唯讀示範管理員（demo-admin）**：Live 是公開網站，示範管理員的帳密直接寫在登入畫面上，所以 GAS 端開啟 `config.readOnlyAdmin`，管理員一律降為 `demo-admin`：簽發 token 時降級，驗證 token 時再降一次（部署前簽出的舊 token 也只剩唯讀）。路由多了一個等級 `admin-write`：

```js
ctx.route('adminOrders',    'admin',       handler);  // admin、demo-admin 都可以看（demo-admin 個資遮罩）
ctx.route('adminSetStatus', 'admin-write', handler);  // 只限完整管理員
// service.js
if (route.access === 'admin-write' && !ctx.isFullAdmin(user)) throw ctx.error('FORBIDDEN', 'Live 示範管理員為唯讀，不能修改資料');
```

唯一例外是**店主帳號**：Email 與密碼只存在 GAS 的 Script Properties（`OWNER_EMAIL`、`OWNER_PASSWORD`），登入時直接比對屬性，簽出的 token `sub` 是 `U-OWNER`，降級時會跳過它。沒有設定店主時，就算有人偽造 `sub: U-OWNER` 也簽不出合法 token；別人也不能用店主 Email 註冊。

瀏覽器 Demo 模式的資料只在自己電腦上，不開這個設定，維持完整管理員。

## Java 對照

URL 層級：

```java
.authorizeHttpRequests(a -> a
        .requestMatchers(HttpMethod.GET, "/api/products/**").permitAll()
        .requestMatchers("/api/admin/**").hasRole("ADMIN")
        .anyRequest().authenticated())
```

方法層級（`@EnableMethodSecurity`）：

```java
@RestController
@RequestMapping("/api/admin/orders")
@PreAuthorize("hasRole('ADMIN')")
public class AdminOrderController {

    @PatchMapping("/{orderId}/status")
    public OrderDto setStatus(@PathVariable String orderId, @RequestBody @Valid StatusRequest req) {
        return orderService.transition(orderId, req.status(), Actor.ADMIN);
    }
}
```

資料層級：

```java
@GetMapping("/api/orders/{orderId}")
public OrderDto get(@PathVariable String orderId, @AuthenticationPrincipal Jwt jwt) {
    return orderRepository.findByOrderIdAndUserId(orderId, jwt.getSubject())   // 查詢條件直接帶擁有者
            .map(OrderDto::from)
            .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "查無此訂單"));
}

// 或用 SpEL 呼叫自訂 Bean
@PreAuthorize("hasRole('ADMIN') or @orderGuard.isOwner(#orderId, authentication)")
public OrderDto get(String orderId) { ... }
```

角色多時改成權限（Permission）：

```java
// ROLE_ADMIN 擁有 order:write、product:write…，檢查時看權限而不是角色
@PreAuthorize("hasAuthority('order:write')")
```

## 概念對照

| 本站 | Spring Security | 說明 |
|---|---|---|
| `ctx.route(name, 'admin', fn)` | `@PreAuthorize("hasRole('ADMIN')")` | 宣告式權限 |
| service.handle 統一檢查 | `AuthorizationFilter` | 集中處理，不散落在業務程式 |
| 401 `UNAUTHORIZED` | `AuthenticationEntryPoint` | 未驗證身分 |
| 403 `FORBIDDEN` | `AccessDeniedHandler` | 身分有了但權限不足 |
| `order.user_id !== user.id` | `findByOrderIdAndUserId` / `@PostAuthorize` | 物件層級授權 |
| 回 404 而不是 403 | 同上 | 不洩漏資源是否存在 |
| JWT `role` claim | `GrantedAuthority` | 角色來源 |

## 面試重點

- **401 和 403 的差別**：401 是「不知道你是誰」（沒登入或 token 失效），403 是「知道你是誰，但你沒有權限」。
- **IDOR（不安全的直接物件參照）**：只檢查「有沒有登入」不夠，還要檢查「這筆資料是不是你的」。例如把網址的訂單編號改成別人的，就看到別人的地址電話。這是 OWASP API Security Top 10 第一名（BOLA）。
- **為什麼前端隱藏按鈕不算權限控制？** 前端程式碼和 API 都公開，任何人都能用 curl 呼叫。權限一定要在後端檢查。
- **role 放在 JWT 裡的風險**：使用者被降權後，舊 token 在到期前仍是管理員。敏感操作可以在 handler 裡再查一次資料庫的最新角色，或縮短 token 效期。
- **RBAC 與 ABAC**：RBAC 依角色決定；ABAC 依屬性（部門、時間、資料擁有者）決定。實務上常混用：角色決定能進哪個功能，屬性決定能看哪些資料。
