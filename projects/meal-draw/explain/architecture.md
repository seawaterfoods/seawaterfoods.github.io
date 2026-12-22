# 整體架構：從 Spring Boot 搬進瀏覽器

吃什麼抽抽樂原本是一個 Spring Boot 專案（meal-draw：Java 25、Spring Boot 4.2、H2）。這個部落格版把它的規則改寫成一份不依賴任何平台的 JavaScript 核心，直接在你的瀏覽器裡執行。架構照抄同站的海味鮮市：所有 API 走同一個入口 `service.handle(req)`，用 `action` 欄位決定要做什麼，外部能力（資料存取、時間、亂數、金鑰）全部由 `deps` 注入。

## 流程

```mermaid
flowchart LR
  UI["頁面<br/>js/ui-*.js"] -- "Api.call(action, data)" --> API["js/api.js<br/>JSON 序列化 + 延遲"]
  API --> S["service.handle(req)<br/>backend/core/service.js"]
  S --> A["auth：登入、JWT"]
  S --> C["catalog：餐廳、菜單、超商品類"]
  S --> M["之後的模組：問卷、抽選、詢問、遊客、菜單、管理"]
  A & C & M --> R["deps.repo<br/>localStorage"]
  M --> P["ctx.places<br/>虛構店家來源"]
```

一次請求的處理順序：

```mermaid
sequenceDiagram
  participant FE as 頁面
  participant Api as Api.call
  participant Svc as service.handle
  participant Mod as 模組 handler
  participant Repo as deps.repo
  FE->>Api: call('me')
  Api->>Svc: {action:"me", token}
  Svc->>Svc: 查路由表、驗證 JWT、檢查角色
  Svc->>Mod: handler(req, user, meta)
  Mod->>Repo: list / insert / update
  Repo-->>Mod: 資料列（純值）
  Mod-->>Svc: 結果物件
  Svc-->>Api: {ok:true, ...} 或 {ok:false, code, status, error}
  Api-->>FE: Promise resolve 或 reject
```

## 本站實作

**目錄結構**

```
projects/meal-draw/
├─ index.html、css/meal.css、js/     前端
├─ explain/*.md                      你正在看的說明
└─ backend/core/                     後端核心：不呼叫任何瀏覽器、GAS 或 Node 的 API
    ├─ enums.js    類別、標籤、份量、交通方式等代碼表
    ├─ seed.js     虛構的店家來源、示範帳號、餐廳菜單、超商品類
    ├─ place.js    店家來源、營業時間、距離、台北時間
    ├─ schema.js   資料表欄位與主鍵
    ├─ service.js  單一入口 + 路由 + 權限檢查
    └─ modules/    各功能（相當於 Controller + Service）
```

`crypto.js` 與 `jwt.js` 沒有另外寫，直接用海味鮮市的 `projects/shop/backend/core/`。

**路由註冊**：每個模組用 `ctx.route(action, 權限, handler)` 宣告，權限是 `public`、`user`、`admin` 三種。

```js
// backend/core/modules/auth.js（節錄）
MealModules.push(function (ctx) {
  ctx.route('me', 'user', function (req, user) {
    return { user: user };
  });
});
```

**單一入口**：查路由、驗證身分、統一錯誤格式。業務錯誤回明確代碼；沒預期到的例外只回「系統忙碌中」，細節交給 `deps.logError`。

```js
// backend/core/service.js（節錄）
function handle(req, meta) {
  try {
    var route = routes[req.action];
    if (!route) throw ctx.error('NOT_FOUND', '未知的 action：' + req.action);

    var user = null;
    if (req.token && authenticator) user = authenticator(req.token, route.access !== 'public');
    if (route.access !== 'public' && !user) throw ctx.error('UNAUTHENTICATED', '請先登入');
    if (route.access === 'admin' && user.role !== 'ADMIN') throw ctx.error('FORBIDDEN', '需要管理員權限');

    var result = route.handler(req, user, meta) || {};
    result.ok = true;
    return result;
  } catch (e) {
    if (e && e.isMealError) return { ok: false, code: e.code, status: e.status, error: e.message };
    if (deps.logError) deps.logError(e, redactRequest(req));
    return { ok: false, code: 'INTERNAL_ERROR', status: 500, error: '系統忙碌中，請稍後再試' };
  }
}
```

路由表用 `Object.create(null)` 建立，`action` 填 `constructor`、`toString` 也找不到內建方法，一律回 404。

**錯誤代碼**沿用 meal-draw README 的錯誤表（`INVALID_BODY` 400、`UNAUTHENTICATED` 401、`FORBIDDEN` 403、`DAILY_LIMIT` 429 等），對照表在 `service.js` 的 `MEAL_STATUS`。Java 版有些訊息是英文，這裡統一改成中文。

**不存的資料**：店名、店的座標、使用者座標都不進資料表。抽選紀錄只存店的外部編號 `ref`，要顯示店名時才向店家來源查。這是 meal-draw 設計文件第 7.1 節的決定：之後若接 Google，依條款只有 `place_id` 可以長期保存。

## Java 對照

meal-draw 是標準的 Spring Boot 分層。Controller 只處理 HTTP，身分由 Spring Security 放進 `@AuthenticationPrincipal`：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawController.java（節錄）
@RestController
@RequestMapping("/api/draws")
public class DrawController {

    @PostMapping("/{id}/accept")
    public Map<String, Object> accept(@AuthenticationPrincipal CurrentUser user, @PathVariable Long id) {
        service.accept(user.userId(), id);
        return Map.of("id", id, "status", DrawStatus.ACCEPTED);
    }

    @GetMapping("/history")
    public List<HistoryItem> history(@AuthenticationPrincipal CurrentUser user) {
        return service.history(user.userId());
    }
}
```

哪些路徑要登入、哪些要管理員，集中寫在 `SecurityConfig`，對應這裡 `ctx.route` 的第二個參數：

```java
// meal-draw：src/main/java/tw/mealdraw/config/SecurityConfig.java（節錄）
.authorizeHttpRequests(a -> a
        .requestMatchers("/", "/index.html", "/app.js", "/app.css", "/admin.html", "/admin.js",
                "/favicon.ico", "/error",
                "/api/auth/**", "/api/guest/**",
                "/swagger-ui/**", "/swagger-ui.html", "/v3/api-docs/**").permitAll()
        .requestMatchers("/api/admin/**").hasRole("ADMIN")
        .requestMatchers("/api/me/**", "/api/draws/**").hasAnyRole("USER", "ADMIN")
        .anyRequest().denyAll())
```

業務錯誤用 `ApiException` 帶狀態碼與代碼丟出，`ProblemHandlers` 統一轉成 RFC 7807 的 `ProblemDetail`，並在 `code` 欄位放錯誤代碼：

```java
// meal-draw：src/main/java/tw/mealdraw/common/ProblemHandlers.java（節錄）
public static ProblemDetail problem(HttpStatus status, String code, String detail) {
    markCode(code);
    ProblemDetail pd = ProblemDetail.forStatusAndDetail(status, detail);
    pd.setType(URI.create("urn:meal-draw:" + code));
    pd.setTitle(code);
    pd.setProperty("code", code);
    return pd;
}

@ExceptionHandler(Exception.class)
ResponseEntity<ProblemDetail> handleUnexpected(Exception e) {
    log.error("Unhandled error", e);
    return ResponseEntity.internalServerError().body(
            problem(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", "Unexpected server error"));
}
```

店家來源是介面，現在只有讀設定檔的 `FakePlaceSource`，對應這裡的 `MealPlaces.source(MealSeed.places)`：

```java
// meal-draw：src/main/java/tw/mealdraw/place/PlaceSource.java
public interface PlaceSource {

    List<Place> nearby(double lat, double lng, int radiusMeters);

    Optional<Place> byRef(String ref);
}
```

## 概念對照

| 本站 | meal-draw（Spring Boot） | 說明 |
|---|---|---|
| `service.handle(req)` | `DispatcherServlet` | 所有請求的進入點 |
| `routes[action]` | `@RequestMapping` | 依 action 或 URL 找處理函式 |
| `ctx.route(name, 'admin', fn)` | `SecurityConfig` 的 `hasRole("ADMIN")` | 權限宣告 |
| handler 的 `user` 參數 | `@AuthenticationPrincipal CurrentUser` | 目前登入的人 |
| `ctx.error(code, msg)` | `new ApiException(status, code, detail)` | 業務錯誤 |
| `{ok:false, code, status, error}` | `ProblemDetail`（RFC 7807）+ `code` | 統一錯誤格式 |
| `MealModules` 各模組 | `auth`、`draw`、`preference` 等套件 | 依功能切分 |
| `deps.repo` | Spring Data JPA Repository | 業務邏輯不綁定儲存方式 |
| `ctx.places` | `PlaceSource` 介面 + `FakePlaceSource` | 店家資料只從來源取 |
| `deps.now`、`deps.random` | 注入的 `Clock`、`Random` bean | 測試可以固定 |

## 面試重點

- **為什麼能搬進瀏覽器？** meal-draw 本來就把時間（`Clock`）、亂數（`Random`）、店家來源（`PlaceSource`）做成可注入的依賴，抽選引擎也是不碰資料庫的純邏輯。搬過來時只要把這些依賴換成 `deps`，規則本身照著翻。
- **單一入口和 RESTful 的取捨**：這裡沒有 HTTP 伺服器，用 `action` 分派比較直接，接近 JSON-RPC。真正的後端（meal-draw）用 REST 路徑，權限可以直接寫在路徑規則上，Swagger 也比較好讀。
- **錯誤處理原則**：可預期的錯誤（每日上限、沒有候選）回明確代碼，前端依代碼顯示提示；沒預期到的例外只回固定訊息，細節記在 log，不把堆疊或內部路由回給前端。
- **資料最小化**：店名與座標不存，抽選紀錄只留外部編號，使用者的位置只在請求中使用。被問到「怎麼保護使用者位置」時，最有說服力的答案是根本沒存。
- **可追問**：「為什麼 core 要寫成 ES5 全域變數？」這樣同一份檔案可以用 `<script>` 載入、用 `node:vm` 跑測試，之後也能原樣放上 Google Apps Script，不需要打包工具。
