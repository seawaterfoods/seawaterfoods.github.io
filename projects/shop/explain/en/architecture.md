# Architecture: a single API entry point and layers

The frontend is a static site on GitHub Pages, the backend is a Google Apps Script (GAS) web app, and data lives in Google Sheets. Every API call goes to the same URL, and the `action` field in the body decides what to do.

## Flow

```mermaid
flowchart LR
  B["Browser<br/>GitHub Pages"] -- "POST text/plain<br/>{action, token, ...}" --> G["GAS doPost<br/>(main.js)"]
  T["Telegram"] -- "Webhook" --> G
  G --> S["Service core<br/>handle(req)"]
  S --> M1["catalog"]
  S --> M2["auth"]
  S --> M3["orders"]
  S --> M4["payment / admin / chat"]
  M1 & M2 & M3 & M4 --> R["Repository interface"]
  R --> SH[("Google Sheets")]
  M4 -.-> EXT["MailApp / NVIDIA LLM / Telegram API"]
```

How one request is handled:

```mermaid
sequenceDiagram
  participant FE as Frontend
  participant Main as doPost
  participant Svc as service.handle
  participant Mod as Module handler
  participant Repo as Repository
  FE->>Main: {action:"createOrder", token, ...}
  Main->>Svc: JSON.parse, then handle
  Svc->>Svc: Look up route, verify JWT, check role
  Svc->>Mod: handler(req, user)
  Mod->>Repo: list / insert / update
  Repo-->>Mod: data
  Mod-->>Svc: result object
  Svc-->>Main: {ok:true, ...} or {ok:false, code, error}
  Main-->>FE: ContentService JSON
```

## Implementation

**Folder layout**

```
projects/shop/
├─ index.html, css/, js/        Frontend (GitHub Pages)
├─ explain/*.md                 The notes you're reading
└─ backend/                     Root folder clasp pushes to GAS
    ├─ core/                    ★ Shared: GAS and Demo mode run the same code
    │   ├─ crypto.js            SHA-256 / HMAC / PBKDF2 / Base64URL
    │   ├─ schema.js, seed.js   Table definitions and demo data
    │   ├─ service.js           Single entry point + routing + access checks
    │   └─ modules/*.js         Feature modules (Controller + Service)
    └─ gas/                     GAS-only: doPost, Sheets repository, integrations
```

**Route registration:** each module registers with `ctx.route(action, access, handler)`.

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

**Single entry point:** `service.handle()` looks up the route, authenticates, and formats errors consistently.

```js
// backend/core/service.js (excerpt)
function handle(req) {
  try {
    var route = routes[req.action];
    if (!route) throw ctx.error('NOT_FOUND', 'Unknown action');
    var user = req.token ? authenticator(req.token) : null;
    if (route.access === 'admin' && user.role !== 'admin') throw ctx.error('FORBIDDEN', 'Admin access required');
    var result = route.handler(req, user);
    result.ok = true;
    return result;
  } catch (e) {
    if (e.isShopError) return { ok: false, code: e.code, status: e.status, error: e.message };
    return { ok: false, code: 'INTERNAL', status: 500, error: 'System busy' };  // never leak internals
  }
}
```

**Dependency injection:** the service never calls `SpreadsheetApp` or `localStorage` directly; it gets them through `deps`.

```js
var service = createShopService({
  repo: SheetRepo(spreadsheetId),     // LocalStorageRepo in Demo mode
  lock: function (fn) { ... },         // LockService
  secret: props.getProperty('JWT_SECRET'),
  mail: ..., llm: ..., telegramSend: ...
});
```

## Java Equivalent

The same layers in Spring Boot 3:

```java
// Controller: HTTP and parameter binding only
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

// Service: business logic, depends on interfaces rather than implementations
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

// Consistent error format (like ShopError + catch)
@RestControllerAdvice
public class GlobalExceptionHandler {
    @ExceptionHandler(ShopException.class)
    ResponseEntity<ErrorResponse> handle(ShopException e) {
        return ResponseEntity.status(e.getStatus())
                .body(new ErrorResponse(false, e.getCode(), e.getMessage()));
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<ErrorResponse> unexpected(Exception e) {
        log.error("Unexpected error", e);        // log it, but don't send the stack trace to the client
        return ResponseEntity.status(500).body(new ErrorResponse(false, "INTERNAL", "System busy"));
    }
}
```

## Concept Mapping

| This site (GAS) | Spring Boot | Notes |
|---|---|---|
| `doPost(e)` single entry point | `DispatcherServlet` | Where every request enters |
| `routes[action]` route table | `@RequestMapping` / `HandlerMapping` | Find the handler by action or URL |
| `ctx.route(name, 'admin', fn)` | `@PostMapping` + `@PreAuthorize` | Route and access declared together |
| `ShopModules` | `@RestController` + `@Service` | Split by feature |
| `deps.repo` | `JpaRepository` interface | Business logic isn't tied to the database |
| `createShopService(deps)` | Constructor injection (`@RequiredArgsConstructor`) | Dependencies come from outside, easy to test |
| `ShopError` + `catch` | Custom exception + `@RestControllerAdvice` | Consistent error format |
| `productView()` | DTO / `record` | Never return entities directly |
| Google Sheets | MySQL / PostgreSQL | Fine for a demo; use a real database in production |

**Why not RESTful URLs?** A GAS deployment has a single URL (`/exec`) and no routing, so requests are dispatched by the action field. That's RPC style (like JSON-RPC or gRPC), which is just as common in the Java world.

## Interview Points

- **Why layers?** Controllers handle the protocol, services hold business rules, repositories handle storage. Changing the database or transport only touches the outer layer. That's exactly how the same service runs in both GAS and the browser here.
- **Error handling principle:** expected business errors (out of stock, no permission) return a clear code; unexpected exceptions return only "system busy", with details in the log, so internals don't leak.
- **GAS limits:** 6 minutes per execution, daily quotas for UrlFetch and MailApp, limited concurrency, and Sheets is not a transactional database. That's why placing orders needs a lock (see "Overselling protection"). With more traffic this should move to Spring Boot + an RDBMS; because it's already layered, the business logic maps over directly.
- **Follow-up question:** "How would you split this into microservices?" Along the current module boundaries: products, accounts, orders, support. Orders and stock would then stay consistent through events or a saga.
