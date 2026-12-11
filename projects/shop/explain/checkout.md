# 下單：防超賣與冪等

下單是整個系統最容易出錯的地方，這裡處理三個問題：

1. **超賣**：剩 3 件，5 個人同時下單，不能 5 筆都成功
2. **重複下單**：網路逾時，使用者又按了一次，不能建立兩筆訂單
3. **竄改價格**：金額一律由後端用資料庫價格計算

結帳完成後，展開「🔁 示範冪等」可以用同一個 requestId 再送一次，會拿到同一筆訂單。

## 流程

```mermaid
sequenceDiagram
  autonumber
  participant B as 瀏覽器
  participant S as createOrder
  participant L as LockService
  participant DB as Sheets
  B->>S: {requestId:"co-xxx", items, 收件資料}
  S->>S: 輸入驗證（鎖外做，縮短持鎖時間）
  S->>L: waitLock(10 秒)
  L-->>S: 取得鎖
  S->>DB: 有沒有 request_id = co-xxx 的訂單？
  alt 已存在（重送）
    DB-->>S: 有
    S-->>B: 回傳原訂單 duplicated:true
  else 第一次
    S->>DB: 讀最新庫存，逐項檢查
    alt 任一商品不足
      S-->>B: 409 庫存不足（什麼都沒扣）
    else 全部足夠
      S->>DB: 扣庫存、寫明細、寫訂單主檔
      S->>DB: SpreadsheetApp.flush()
    end
  end
  S->>L: releaseLock()
  S->>S: 發布 order:created 事件（寄信），在鎖外執行
  S-->>B: {order, duplicated:false}
```

沒有鎖會發生什麼事（Race Condition）：

```mermaid
sequenceDiagram
  participant A as 請求 A
  participant DB as 庫存 = 1
  participant B as 請求 B
  A->>DB: 讀到庫存 1
  B->>DB: 讀到庫存 1
  A->>DB: 1 ≥ 1，寫入 0
  B->>DB: 1 ≥ 1，寫入 0
  Note over DB: 賣出 2 件，實際只有 1 件
```

## 本站實作

```js
// backend/core/modules/orders.js（節錄）
ctx.route('createOrder', 'public', function (req, user) {
  var requestId = ctx.text(req.requestId, 'requestId', { max: 64, pattern: /^[\w-]+$/ });
  var lines = parseItems(req.items);          // 驗證、合併重複品項
  // ……收件資料驗證……

  var created = ctx.withLock(function () {
    // 1. 冪等
    var dup = ctx.find('orders', 'request_id', requestId);
    if (dup) return { order: dup, duplicated: true };

    // 2. 先全部檢查，再全部扣（避免扣到一半才發現不夠）
    var products = lines.map(function (l) {
      var p = ctx.find('products', 'id', l.product_id);
      if (Number(p.stock) < l.qty) throw ctx.error('CONFLICT', '「' + p.name + '」庫存不足');
      return p;
    });

    // 3. 扣庫存、用資料庫價格計算金額
    lines.forEach(function (l, i) {
      ctx.repo.update('products', 'id', products[i].id, { stock: products[i].stock - l.qty });
      subtotal += Number(products[i].price) * l.qty;
    });

    // 4. 先寫明細，最後寫主檔
    ...
  });

  ctx.publish('order:created', { order: view });   // 鎖外：寄信慢，不要佔著鎖
});
```

GAS 端的鎖（`backend/gas/integrations.js`）：

```js
var _gasLockDepth = 0;

function gasLock(repo) {
  return function (fn) {
    // 可重入：createOrder 已持有鎖時，內部的 transitionOrder 再呼叫 withLock 不能卡住自己
    if (_gasLockDepth > 0) { _gasLockDepth++; try { return fn(); } finally { _gasLockDepth--; } }

    var lock = LockService.getScriptLock();       // 整個專案共用一把鎖
    if (!lock.tryLock(10000)) throw new ShopError('TOO_MANY_REQUESTS', '目前下單人數較多，請稍後再試');
    _gasLockDepth = 1;
    try {
      repo.clearCache();                           // 拿到鎖之後重新讀取，避免用到舊資料
      return fn();
    } finally {
      SpreadsheetApp.flush();                      // 確保寫入完成才放鎖
      _gasLockDepth = 0;
      lock.releaseLock();
    }
  };
}
```

**前端如何產生 requestId**（`js/ui-checkout.js`）：進入結帳頁時產生並存在 sessionStorage，送出失敗重試時沿用，成功後才清除。

```js
function requestId() {
  var id = sessionStorage.getItem('swf_checkout_request');
  if (!id) { id = 'co-' + Date.now().toString(36) + '-' + random(); sessionStorage.setItem(..., id); }
  return id;
}
```

**測試**（`tools/tests/orders.test.mjs`）：「庫存 3 件，5 個人各買 1 件，只有 3 筆成功」、「同一個 requestId 重送只扣一次庫存」、「庫存不足時整筆失敗，不會只扣部分」。

**冪等命中時的個資**：拿到重複的 requestId 時，只有原訂單本人（同一會員或同一支手機）才拿到完整收件資料，其他人拿遮罩版。前端的 requestId 用 `crypto.getRandomValues` 產生。

**防止庫存被鎖死（Live 模式）**：未付款訂單會扣庫存，所以有人大量下單不付款就能讓別人買不到。GAS 端開啟三道限制：全站每 10 分鐘最多 30 張新訂單（GAS 拿不到客人 IP，只能做全站上限）、同一支手機最多 3 張待付款訂單、每小時的觸發器把超過 2 小時未付款的訂單以 `system` 身分取消並回補庫存（`expirePendingOrders`）。

## Java 對照

方法一：**條件式更新**（最簡單也最常用，一條 SQL 完成檢查與扣減）

```java
public interface ProductRepository extends JpaRepository<Product, String> {
    @Modifying
    @Query("UPDATE Product p SET p.stock = p.stock - :qty WHERE p.id = :id AND p.stock >= :qty")
    int deductStock(@Param("id") String id, @Param("qty") int qty);   // 回傳 0 代表庫存不足
}

@Transactional
public OrderDto create(CreateOrderRequest req, String idempotencyKey, Long userId) {
    // 冪等：idempotency_key 欄位有唯一索引
    var existing = orderRepository.findByIdempotencyKey(idempotencyKey);
    if (existing.isPresent()) return OrderDto.duplicated(existing.get());

    int subtotal = 0;
    var order = Order.pending(userId, req.customer(), req.payment(), idempotencyKey);
    for (var line : req.items()) {
        if (productRepository.deductStock(line.productId(), line.qty()) == 0) {
            throw new ShopException(ErrorCode.CONFLICT, "庫存不足：" + line.productId());
            // 丟出 RuntimeException → 整個交易 rollback，前面扣過的也會還原
        }
        var p = productRepository.getReferenceById(line.productId());
        order.addItem(p, line.qty());                      // 價格取自資料庫
        subtotal += p.getPrice() * line.qty();
    }
    order.setTotals(subtotal, shippingPolicy.feeFor(subtotal));

    try {
        orderRepository.saveAndFlush(order);
    } catch (DataIntegrityViolationException e) {         // 兩個重送同時進來，唯一索引擋下第二筆
        return OrderDto.duplicated(orderRepository.findByIdempotencyKey(idempotencyKey).orElseThrow());
    }
    events.publishEvent(new OrderCreatedEvent(order.getOrderId()));
    return OrderDto.from(order);
}
```

方法二：**悲觀鎖**（先鎖住列再檢查，邏輯複雜時用）

```java
@Lock(LockModeType.PESSIMISTIC_WRITE)                    // SELECT ... FOR UPDATE
@Query("SELECT p FROM Product p WHERE p.id IN :ids ORDER BY p.id")   // 固定順序避免死結
List<Product> findAllForUpdate(@Param("ids") List<String> ids);
```

方法三：**樂觀鎖**（衝突少時效能好，失敗就重試）

```java
@Entity
public class Product {
    @Id private String id;
    private int stock;
    @Version private long version;        // UPDATE ... WHERE id = ? AND version = ?，失敗丟 OptimisticLockException
}
```

寄信在交易提交後才做：

```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
@Async
public void onOrderCreated(OrderCreatedEvent e) { mailService.sendOrderCreated(e.orderId()); }
```

## 概念對照

| 本站（GAS） | Java / Spring | 說明 |
|---|---|---|
| `LockService.getScriptLock()` | `@Transactional` + 列鎖 / 條件式 UPDATE | GAS 沒有交易，只能用全域鎖 |
| 全域一把鎖 | 列層級鎖（只鎖相關商品） | 本站粒度大，同時只能處理一筆下單 |
| `tryLock(10000)` 逾時 | `lock_timeout` / `@QueryHints` 設定逾時 | 等太久就失敗，不要無限等待 |
| 先檢查全部再扣 | 交易 rollback | GAS 沒有 rollback，只能靠順序避免半套狀態 |
| `request_id` 欄位 + 鎖內查詢 | `Idempotency-Key` header + 唯一索引 | 冪等 |
| `SpreadsheetApp.flush()` | `saveAndFlush()` / commit | 確保寫入 |
| `publish('order:created')` 鎖外 | `@TransactionalEventListener(AFTER_COMMIT)` | 慢動作不佔鎖、不在交易內 |
| 多台伺服器 | Redis 分散式鎖（Redisson）/ 資料庫鎖 | GAS 的 Script Lock 已是跨執行個體的 |

## 面試重點

- **防超賣的幾種做法與取捨**：條件式 UPDATE（`stock >= qty`）最簡單、效能好；悲觀鎖適合「讀完要做複雜判斷再寫」；樂觀鎖適合衝突少的情境；高併發秒殺會把庫存預載到 Redis 用 `DECR` 或 Lua 腳本原子扣減，再非同步寫回資料庫。
- **冪等為什麼重要**：網路層的重試（使用者重按、前端自動重試、閘道重送）一定會發生。下單、付款、退款這類有副作用的 API 都要能承受重送。金流的付款結果通知也常重送，常見做法是以交易編號做唯一鍵，狀態已是終態就直接回成功。
- **冪等鍵由誰產生**：客戶端產生（本站做法），伺服器記住「這個鍵已處理過、結果是什麼」。鍵的有效期限要明確（例如 24 小時）。
- **GAS 的限制**：沒有交易與 rollback，所以程式刻意「先全部檢查、再全部寫入、主檔最後寫」。如果寫到一半 GAS 逾時，可能留下孤兒明細，但不會出現沒有明細的訂單。這種情況在資料庫用交易就能完全避免，這也是我會建議正式系統用 RDBMS 的原因。
- **持鎖時間要短**：驗證在鎖外做、寄信在鎖外做，鎖裡只做讀庫存與寫入。
