# 整體架構：單一入口 API 與分層

前端是放在 GitHub Pages 的靜態網頁，後端是 Google Apps Script（GAS）Web App，資料存在 Google Sheets。所有 API 都走同一個網址，用 body 裡的 `action` 決定要做什麼。

## 流程

```mermaid
flowchart LR
  B["瀏覽器<br/>GitHub Pages"] -- "POST text/plain<br/>{action, token, ...}" --> G["GAS doPost<br/>(main.js)"]
  T["Telegram"] -- "Webhook" --> G
  G --> S["Service 核心<br/>handle(req)"]
  S --> M1["catalog"]
  S --> M2["auth"]
  S --> M3["orders"]
  S --> M4["payment / admin / chat"]
  M1 & M2 & M3 & M4 --> R["Repository 介面"]
  R --> SH[("Google Sheets")]
  M4 -.-> EXT["MailApp / NVIDIA LLM / Telegram API"]
```

一次請求的處理順序：

```mermaid
sequenceDiagram
  participant FE as 前端
  participant Main as doPost
  participant Svc as service.handle
  participant Mod as 模組 handler
  participant Repo as Repository
  FE->>Main: {action:"createOrder", token, ...}
  Main->>Svc: JSON.parse 後交給 handle
  Svc->>Svc: 查路由表、驗證 JWT、檢查角色
  Svc->>Mod: handler(req, user)
  Mod->>Repo: list / insert / update
  Repo-->>Mod: 資料
  Mod-->>Svc: 結果物件
  Svc-->>Main: {ok:true, ...} 或 {ok:false, code, error}
  Main-->>FE: ContentService JSON
```

## 本站實作

**目錄結構**

```
projects/shop/
├─ index.html、css/、js/        前端（GitHub Pages）
├─ explain/*.md                 你正在看的說明文件
└─ backend/                     clasp 推送到 GAS 的根目錄
    ├─ core/                    ★ 前後端共用：GAS 與 Demo 模式跑的是同一份
    │   ├─ crypto.js            SHA-256 / HMAC / PBKDF2 / Base64URL
    │   ├─ schema.js、seed.js   資料表定義與示範資料
    │   ├─ service.js           單一入口 + 路由 + 權限檢查
    │   └─ modules/*.js         各功能模組（相當於 Controller + Service）
    └─ gas/                     只在 GAS 執行：doPost、Sheets Repository、外部整合
```

**路由註冊**：每個模組用 `ctx.route(action, 權限, handler)` 註冊。

```js
// backend/core/modules/catalog.js
ShopModules.push(function (ctx) {
  ctx.route('shopInfo', 'public', function () {
    var products = ctx.repo.list('products')
      .filter(function (p) { return ctx.bool(p.active); })
      .map(ctx.productView);          // Entity → DTO
    return { products: products, shipping: { ... } };
  });
});
```

**單一入口**：`service.handle()` 負責查路由、驗證身分、統一錯誤格式。

```js
// backend/core/service.js（節錄）
function handle(req) {
  try {
    var route = routes[req.action];
    if (!route) throw ctx.error('NOT_FOUND', '未知的 action');
    var user = req.token ? authenticator(req.token) : null;
    if (route.access === 'admin' && user.role !== 'admin') throw ctx.error('FORBIDDEN', '需要管理員權限');
    var result = route.handler(req, user);
    result.ok = true;
    return result;
  } catch (e) {
    if (e.isShopError) return { ok: false, code: e.code, status: e.status, error: e.message };
    return { ok: false, code: 'INTERNAL', status: 500, error: '系統忙碌中' };  // 不洩漏內部錯誤
  }
}
```

**依賴注入**：service 不直接呼叫 `SpreadsheetApp` 或 `localStorage`，而是透過 `deps` 取得。

```js
var service = createShopService({
  repo: SheetRepo(spreadsheetId),     // Demo 模式換成 LocalStorageRepo
  lock: function (fn) { ... },         // LockService
  secret: props.getProperty('JWT_SECRET'),
  mail: ..., llm: ..., telegramSend: ...
});
```

## Java 對照

同樣的分層在 Spring Boot 3 會長這樣：

```java
// Controller：只處理 HTTP 與參數綁定
@RestController
@RequestMapping("/api/products")
@RequiredArgsConstructor
public class ProductController {
    private final ProductService productService;

    @GetMapping
    public ShopInfoResponse list() {
        return productService.shopInfo();
    }
}

// Service：業務邏輯，依賴介面而不是實作
@Service
@RequiredArgsConstructor
public class ProductService {
    private final ProductRepository productRepository;

    @Transactional(readOnly = true)
    public ShopInfoResponse shopInfo() {
        var products = productRepository.findByActiveTrue().stream()
                .map(ProductDto::from)            // Entity → DTO
                .toList();
        return new ShopInfoResponse(products, ShippingRule.DEFAULT);
    }
}

// 統一錯誤格式（對應 ShopError + catch）
@RestControllerAdvice
public class GlobalExceptionHandler {
    @ExceptionHandler(ShopException.class)
    ResponseEntity<ErrorResponse> handle(ShopException e) {
        return ResponseEntity.status(e.getStatus())
                .body(new ErrorResponse(false, e.getCode(), e.getMessage()));
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<ErrorResponse> unexpected(Exception e) {
        log.error("未預期錯誤", e);                // 記 log，但不把 stack trace 回給前端
        return ResponseEntity.status(500).body(new ErrorResponse(false, "INTERNAL", "系統忙碌中"));
    }
}
```

## 概念對照

| 本站（GAS） | Spring Boot | 說明 |
|---|---|---|
| `doPost(e)` 單一入口 | `DispatcherServlet` | 所有請求的進入點 |
| `routes[action]` 路由表 | `@RequestMapping` / `HandlerMapping` | 依 action 或 URL 找處理函式 |
| `ctx.route(name, 'admin', fn)` | `@PostMapping` + `@PreAuthorize` | 路由與權限宣告在一起 |
| `ShopModules` 各模組 | `@RestController` + `@Service` | 依功能切分 |
| `deps.repo` | `JpaRepository` 介面 | 業務邏輯不綁定資料庫 |
| `createShopService(deps)` | 建構子注入（`@RequiredArgsConstructor`） | 依賴由外部提供，方便測試 |
| `ShopError` + `catch` | 自訂 Exception + `@RestControllerAdvice` | 統一錯誤格式 |
| `productView()` | DTO / `record` | 不直接把 Entity 回給前端 |
| Google Sheets | MySQL / PostgreSQL | 示範用，實務上要換成資料庫 |

**為什麼不用 RESTful 的多個 URL？** GAS 一個部署只有一個網址（`/exec`），沒有路由功能，所以用 action 欄位分派。這其實接近 RPC 風格（像 JSON-RPC、gRPC），在 Java 世界一樣常見。

## 面試重點

- **為什麼要分層？** Controller 只處理協定，Service 放業務規則，Repository 負責存取。換資料庫或換傳輸方式時，只動最外層。本站就是靠這個，讓同一份 service 在 GAS 和瀏覽器都能跑。
- **錯誤處理的原則**：可預期的業務錯誤（庫存不足、權限不足）回傳明確代碼；未預期的例外只回「系統忙碌」，細節記在 log，避免洩漏內部資訊。
- **GAS 的限制**：單次執行上限 6 分鐘、UrlFetch 與 MailApp 每日配額、同時執行數有限、Sheets 不是交易型資料庫。這也是為什麼下單要加鎖（見「下單防超賣」）。流量變大時應遷移到 Spring Boot + RDBMS，因為已經分層，遷移時業務邏輯可以直接對照搬過去。
- **可追問**：「如果要拆成微服務，你會怎麼切？」可依目前的模組邊界切成商品、會員、訂單、客服，訂單與庫存之間改用事件或 Saga 維持一致性。
