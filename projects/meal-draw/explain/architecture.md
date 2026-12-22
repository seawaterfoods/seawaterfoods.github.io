# 整體架構：從 Spring Boot 搬進瀏覽器

吃什麼抽抽樂原本是一個 Spring Boot 專案（meal-draw：Java 25、Spring Boot 4.2、H2）。這個部落格版把它的遊客抽選規則改寫成一份不依賴任何平台的 JavaScript 核心，直接在你的瀏覽器裡執行。架構照抄同站的海味鮮市：所有 API 走同一個入口 `service.handle(req)`，用 `action` 欄位決定要做什麼，外部能力（資料存取、時間、亂數、計數器）全部由 `deps` 注入。

部落格版只有遊客模式，不用登入，打開頁面就能抽。Java 版的會員功能（登入、問卷、每日上限、歷史紀錄、管理頁）沒有搬過來，清單與理由在「Java 版才有的功能」那篇。

## 流程

```mermaid
flowchart LR
  UI["頁面<br/>js/ui-*.js"] -- "Api.call(action, data)" --> API["js/api.js<br/>JSON 序列化 + 延遲"]
  API --> S["service.handle(req)<br/>backend/core/service.js"]
  S --> I["info：示範地點、代碼表"]
  S --> C["catalog：餐廳、菜單、超商品類"]
  S --> G["guest：遊客抽選"]
  C --> R["deps.repo<br/>localStorage"]
  G --> P["ctx.places<br/>虛構店家來源"]
  G --> C
```

一次請求的處理順序：

```mermaid
sequenceDiagram
  participant FE as 頁面
  participant Api as Api.call
  participant Svc as service.handle
  participant Mod as 模組 handler
  participant Repo as deps.repo
  FE->>Api: call('demoInfo')
  Api->>Svc: {action:"demoInfo"}
  Svc->>Svc: 查路由表，找不到回 404
  Svc->>Mod: handler(req, meta)
  Mod->>Repo: list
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
    ├─ enums.js    類別、超商格子、菜色來源提醒、遊客搜尋半徑
    ├─ seed.js     虛構的店家來源、餐廳菜單、超商品類
    ├─ place.js    店家來源、營業時間、距離、台北時間
    ├─ schema.js   資料表欄位（只有 restaurants、menu_items、convenience_items）
    ├─ engine.js   抽選引擎：純邏輯，平均抽店、抽菜、配超商組合與保底
    ├─ service.js  單一入口 + 路由 + 統一錯誤格式
    └─ modules/    各功能（相當於 Controller + Service）
```

**路由註冊**：每個模組用 `ctx.route(action, 'public', handler)` 宣告。部落格版沒有登入，第二個參數只能是 `public`，填別的值在建立 service 時就丟錯。留著這個參數，是為了讓每個路由一眼看得出是公開的，對應 Java 版 `SecurityConfig` 的 `permitAll()`。

```js
// projects/meal-draw/backend/core/modules/info.js（節錄）
MealModules.push(function (ctx) {
  ctx.route('demoInfo', 'public', function () {
    return {
      location: MealSeed.location,
      enums: {
        categories: MealEnums.CATEGORIES, slots: MealEnums.SLOTS, labels: MealEnums.label,
        defaultRadius: MealEnums.DEFAULT_RADIUS
      }
    };
  });
});
```

```js
// projects/meal-draw/backend/core/service.js（節錄）
route: function (action, access, handler) {
  if (access !== 'public') throw new Error('部落格版只有公開的 action：' + action);
  if (routes[action]) throw new Error('重複註冊 action：' + action);
  routes[action] = { access: access, handler: handler };
},
```

**單一入口**：查路由、統一錯誤格式。業務錯誤回明確代碼；沒預期到的例外只回「系統忙碌中」，細節交給 `deps.logError`。請求裡可能有使用者的座標，所以錯誤紀錄只記 `action`。

```js
// projects/meal-draw/backend/core/service.js（節錄）
function handle(req, meta) {
  req = req || {};
  meta = meta || {};
  try {
    var route = routes[req.action];
    if (!route) throw ctx.error('NOT_FOUND', '未知的 action：' + req.action);

    var result = route.handler(req, meta) || {};
    result.ok = true;
    return result;
  } catch (e) {
    if (e && e.isMealError) return { ok: false, code: e.code, status: e.status, error: e.message };
    // 只記 action：請求裡可能有使用者的座標，不寫進錯誤紀錄
    if (deps.logError) deps.logError(e, { action: req.action });
    return { ok: false, code: 'INTERNAL_ERROR', status: 500, error: '系統忙碌中，請稍後再試' };
  }
}
```

路由表用 `Object.create(null)` 建立，`action` 填 `constructor`、`toString` 也找不到內建方法，一律回 404。

**錯誤代碼**沿用 meal-draw README 的錯誤表，只留遊客模式用得到的四個：`INVALID_BODY` 400、`NOT_FOUND` 404、`RATE_LIMITED` 429、`INTERNAL_ERROR` 500，對照表在 `service.js` 的 `MEAL_STATUS`。Java 版有些訊息是英文，這裡統一改成中文。

**不存的資料**：遊客抽選不建任何紀錄。資料表只有我們自己整理的餐廳、菜單、超商品類三張，餐廳只存店家來源的外部編號 `ref`，店名與店的座標要顯示時才向來源查，使用者的座標只在請求中使用。這是 meal-draw 設計文件第 7.1 節的決定：之後若接 Google，依條款只有 `place_id` 可以長期保存。

## Java 對照

meal-draw 是標準的 Spring Boot 分層。部落格版搬的是遊客抽選，對應的 Controller 不需要登入，用 `HttpServletRequest` 拿來源 IP 做頻率限制，這就是這裡 handler 的 `meta` 參數要放的東西：

```java
// meal-draw：src/main/java/tw/mealdraw/guest/GuestController.java（節錄）
/** 訪客抽選：不登入、不建紀錄、不碰偏好與待補菜單，半徑固定 1500 公尺，品項均勻隨機。 */
@RestController
@RequestMapping("/api/guest")
public class GuestController {

    @PostMapping("/draws")
    @Transactional(readOnly = true)
    public DrawResponse draw(HttpServletRequest http, @RequestBody(required = false) DrawRequest body) {
        // 流量檢查在最前面：之後即使是 422 也算一次請求
        limiter.check(http.getRemoteAddr());
        DrawRequest request = body == null ? DrawRequest.none() : body;
        request.validate();
        // ……
    }
}
```

哪些路徑公開、哪些要登入或管理員，集中寫在 `SecurityConfig`。部落格版只用到第一行 `permitAll()` 的那一層，對應這裡 `ctx.route` 的第二個參數：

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
| `ctx.route(name, 'public', fn)` | `SecurityConfig` 的 `permitAll()` | 權限宣告，部落格版只有公開 |
| handler 的 `meta` 參數 | `HttpServletRequest`（`getRemoteAddr()`） | 伺服器端才知道的資訊，前端不能偽造 |
| `ctx.error(code, msg)` | `new ApiException(status, code, detail)` | 業務錯誤 |
| `{ok:false, code, status, error}` | `ProblemDetail`（RFC 7807）+ `code` | 統一錯誤格式 |
| `MealModules` 各模組 | `guest`、`draw`、`catalog` 等套件 | 依功能切分 |
| `deps.repo` | Spring Data JPA Repository | 業務邏輯不綁定儲存方式 |
| `ctx.places` | `PlaceSource` 介面 + `FakePlaceSource` | 店家資料只從來源取 |
| `deps.now`、`deps.random` | 注入的 `Clock`、`Random` bean | 測試可以固定 |
| 沒有登入 | `JwtService`、`JwtAuthFilter`、`AuthController` | Java 版另有 JWT 登入與會員功能，部落格版整個在瀏覽器裡執行，拿掉登入比較好操作 |

## 面試重點

- **為什麼能搬進瀏覽器？** meal-draw 本來就把時間（`Clock`）、亂數（`Random`）、店家來源（`PlaceSource`）做成可注入的依賴，抽選引擎也是不碰資料庫的純邏輯。搬過來時只要把這些依賴換成 `deps`，規則本身照著翻。
- **單一入口和 RESTful 的取捨**：這裡沒有 HTTP 伺服器，用 `action` 分派比較直接，接近 JSON-RPC。Java 版（meal-draw）用 REST 路徑，權限可以直接寫在路徑規則上，Swagger 也比較好讀。
- **錯誤處理原則**：可預期的錯誤（輸入不合法、請求太頻繁）回明確代碼，前端依代碼顯示提示；沒預期到的例外只回固定訊息，細節記在 log，不把堆疊或內部路由回給前端。
- **資料最小化**：店名與座標不存，遊客抽選不建紀錄，使用者的位置只在請求中使用，錯誤紀錄也只記 `action`。資料表裡沒有任何一欄放使用者的位置，`localStorage` 的 `meal_demo_db` 打開來看只有餐廳、菜單、超商品類三張表。其他防護見「資安取捨」那篇。
- **為什麼部落格版拿掉登入？** 後端就在訪客自己的瀏覽器裡，帳號、密碼雜湊和簽章金鑰都看得到也改得動，登入在這裡保護不了什麼，只會多一道操作。Java 版的 JWT 登入與會員功能還在原本的專案裡。
- **可追問**：「為什麼 core 要寫成 ES5 全域變數？」這樣同一份檔案可以用 `<script>` 載入、用 `node:vm` 跑測試，之後也能原樣放上 Google Apps Script，不需要打包工具。
