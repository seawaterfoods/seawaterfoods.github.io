# Demo 模式：同一份 Service 換掉 Repository

Demo 模式下沒有任何網路請求，後端程式直接在你的瀏覽器裡執行。重點是：**它跑的不是另外寫的假資料，而是和 GAS 完全相同的 `backend/core/*.js`**，只是把資料存取、鎖、寄信這些外部依賴換成瀏覽器版本。

## 流程

```mermaid
flowchart TB
  subgraph 共用["backend/core（同一份程式碼）"]
    S["createShopService(deps)"]
    M["modules: catalog / auth / orders / payment / admin / chat"]
    S --- M
  end
  subgraph Live["Live 模式（GAS）"]
    R1["SheetRepo<br/>Google Sheets"]
    L1["LockService"]
    X1["MailApp / NVIDIA LLM / Telegram"]
  end
  subgraph Demo["Demo 模式（瀏覽器）"]
    R2["LocalStorageRepo<br/>localStorage"]
    L2["不需要鎖（單執行緒）"]
    X2["寫入 outbox / 規則式客服"]
  end
  S -- "deps 注入" --> Live
  S -- "deps 注入" --> Demo
```

## 本站實作

Repository 只需要實作五個方法，兩個環境各寫一份：

```js
// 介面（約定）
// list(table) → rows
// insert(table, row)
// update(table, keyField, id, patch) → row | null
// remove(table, keyField, id)
// reset({ table: rows })
```

```js
// projects/shop/js/demo-backend.js（節錄）
function LocalStorageRepo() {
  var db = JSON.parse(localStorage.getItem('swf_demo_db') || 'null') || { tables: {} };
  function save() { localStorage.setItem('swf_demo_db', JSON.stringify(db)); }
  return {
    list: function (t) { return JSON.parse(JSON.stringify(db.tables[t] || [])); },  // 回傳副本
    insert: function (t, row) { (db.tables[t] = db.tables[t] || []).push(row); save(); },
    ...
  };
}

var service = createShopService({
  repo: LocalStorageRepo(),
  randomHex: function (n) { /* crypto.getRandomValues */ },
  secret: localStorage 中隨機產生的金鑰,
  // 沒有 lock、mail、llm：service 內部會自動略過或改用替代方案
});
```

前端呼叫時，Demo 與 Live 走同一個 `Api.call()`，差別只在最後一步：

```js
if (mode === 'demo') {
  // 先 JSON 序列化再反序列化，確保前後端不共用物件參照，行為和走網路一致
  res = JSON.parse(JSON.stringify(demoService().handle(JSON.parse(JSON.stringify(body)))));
} else {
  res = await fetch(apiUrl, { ... }).then(r => r.json());
}
```

**同一份程式碼也拿來跑測試**：`node tools/test-shop.mjs` 用 `node:vm` 載入 `backend/core`，注入記憶體版 Repository 後呼叫 `service.handle()`。

## Java 對照

這就是「依賴反轉」：Service 依賴介面，不依賴實作。

```java
// 介面
public interface OrderRepository {
    Optional<Order> findById(String orderId);
    Order save(Order order);
}

// 正式環境：JPA 實作（Spring Data 自動產生）
public interface JpaOrderRepository extends OrderRepository, JpaRepository<Order, String> {}

// 測試或 Demo：記憶體實作
public class InMemoryOrderRepository implements OrderRepository {
    private final Map<String, Order> store = new ConcurrentHashMap<>();
    public Optional<Order> findById(String id) { return Optional.ofNullable(store.get(id)); }
    public Order save(Order o) { store.put(o.getOrderId(), o); return o; }
}

// Service 完全不知道底下是哪一個
@Service
@RequiredArgsConstructor
public class OrderService {
    private final OrderRepository orderRepository;
}
```

用 Spring Profile 切換實作：

```java
@Configuration
public class RepositoryConfig {
    @Bean
    @Profile("demo")
    OrderRepository inMemoryOrderRepository() { return new InMemoryOrderRepository(); }
}
// 啟動時：java -jar shop.jar --spring.profiles.active=demo
```

單元測試時直接 new 一個：

```java
@Test
void createOrder_deductsStock() {
    var repo = new InMemoryOrderRepository();
    var service = new OrderService(repo, new InMemoryProductRepository(seed()));
    service.create(request("P001", 2), "req-1");
    assertThat(productRepo.findById("P001").orElseThrow().getStock()).isEqualTo(23);
}
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `deps.repo` 介面約定 | `interface OrderRepository` | 依賴抽象 |
| `SheetRepo` / `LocalStorageRepo` | `JpaRepository` / `InMemoryRepository` | 多個實作 |
| `createShopService(deps)` | 建構子注入 | 依賴從外部傳入 |
| Demo / Live 切換 | `@Profile("demo")` | 依環境選擇實作 |
| `tools/test-shop.mjs` | JUnit 5 + 記憶體 Repository | 不用連資料庫就能測業務邏輯 |
| Demo 不呼叫 LLM | 用 `@MockBean` 或 Stub 取代外部 API | 機密與外部服務不進測試環境 |

## 面試重點

- **為什麼做 Demo 模式？** 面試現場網路不穩、GAS 配額用完，或面試官只是想快速點點看，都不會卡住。也證明業務邏輯真的和基礎設施解耦，不是只在投影片上分層。
- **哪些東西不能放進 Demo？** LLM 的 API Key。任何放在前端的東西都等於公開，所以 Demo 模式的客服改用規則式回覆。
- **SOLID 的哪一條？** 依賴反轉原則（DIP）：高層模組（OrderService）不依賴低層模組（Sheets、JPA），兩者都依賴抽象（Repository 介面）。
- **可追問**：「InMemory 測試和真實資料庫測試的差別？」記憶體版測不到 SQL、交易隔離、唯一索引這些資料庫行為，所以實務上還會用 Testcontainers 跑整合測試。
