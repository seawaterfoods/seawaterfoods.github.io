# 購物車與運費計算

購物車只存在瀏覽器的 localStorage，內容只有「商品 ID 與數量」。前端算出的金額只是給使用者看的，**下單時後端會用資料庫的價格重新計算一次**。

## 流程

```mermaid
sequenceDiagram
  participant U as 使用者
  participant C as Cart（前端）
  participant LS as localStorage
  participant S as 後端 createOrder
  U->>C: 加入商品
  C->>C: 檢查數量 ≤ 前端已知庫存
  C->>LS: 存 {P001: 2, P005: 1}
  U->>C: 前往結帳
  C->>S: items: [{product_id, qty}]（不送價格）
  S->>S: 用資料庫價格計算小計與運費
  S->>S: 在鎖內再次檢查庫存
  S-->>C: 以後端計算的金額建立訂單
```

## 本站實作

前端只記 ID 與數量：

```js
// projects/shop/js/ui-cart.js
var cart = UI.store('swf_cart') || {};        // { "P001": 2, "P005": 1 }

function totals() {                            // 顯示用
  var sub = items().reduce(function (s, it) { return s + it.product.price * it.qty; }, 0);
  var fee = sub === 0 || sub >= ship.freeThreshold ? 0 : ship.fee;
  return { sub: sub, ship: fee, total: sub + fee };
}
```

商品重新載入後自動校正：已下架或缺貨的商品移除，數量超過庫存的壓回上限。

```js
function reconcile() {
  Object.keys(cart).forEach(function (id) {
    var p = Catalog.byId(id);
    if (!p || p.stock <= 0) delete cart[id];
    else if (cart[id] > p.stock) cart[id] = p.stock;
  });
}
```

運費規則由後端 `shopInfo` 提供（滿 NT$1,500 免運，否則 NT$160），前端不寫死。後端下單時的計算：

```js
// backend/core/modules/orders.js（節錄）
var subtotal = 0;
lines.forEach(function (l) { subtotal += Number(product.price) * l.qty; });  // 用資料庫價格
var shipping = subtotal >= ctx.config.freeShipping ? 0 : ctx.config.shippingFee;
```

## Java 對照

金額計算放在後端的 Domain 物件裡，並用整數或 `BigDecimal`，不用 `double`：

```java
public record CartLine(String productId, int qty) {}

@Component
public class ShippingPolicy {
    private static final int FEE = 160;
    private static final int FREE_THRESHOLD = 1500;

    public int feeFor(int subtotal) {
        return subtotal >= FREE_THRESHOLD ? 0 : FEE;
    }
}

@Service
@RequiredArgsConstructor
public class PricingService {
    private final ProductRepository productRepository;
    private final ShippingPolicy shippingPolicy;

    public Quote quote(List<CartLine> lines) {
        var ids = lines.stream().map(CartLine::productId).toList();
        var products = productRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(Product::getId, Function.identity()));

        int subtotal = lines.stream()
                .mapToInt(l -> products.get(l.productId()).getPrice() * l.qty())   // 只信任資料庫價格
                .sum();
        return new Quote(subtotal, shippingPolicy.feeFor(subtotal));
    }
}
```

登入會員的購物車若要跨裝置同步，可改存 Redis：

```java
// key: cart:{userId}，Hash 結構 productId → qty，設定 30 天過期
redisTemplate.opsForHash().increment("cart:" + userId, productId, 1);
redisTemplate.expire("cart:" + userId, Duration.ofDays(30));
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| localStorage 購物車 | 前端狀態 / Redis Hash | 訪客用前端，會員可存伺服器 |
| 只送 `product_id` + `qty` | `CartLine` record | 不讓客戶端決定價格 |
| 後端重算金額 | `PricingService` | 價格以伺服器為準 |
| 運費規則從 API 取得 | `ShippingPolicy` + 設定檔 | 規則集中一處 |
| `Number` 整數金額 | `int`（以元為單位）/ `BigDecimal` | 避免浮點誤差 |
| `reconcile()` | 結帳前重新報價 | 處理價格或庫存變動 |

## 面試重點

- **為什麼不能相信前端價格？** 任何人都能用 DevTools 或 curl 改請求。如果後端直接用前端傳來的金額，就能用 1 元買到干貝。這屬於 OWASP 的「商業邏輯漏洞」。
- **金額為什麼不用 double？** `0.1 + 0.2 != 0.3`。台幣沒有小數可以用整數；有小數的幣別用 `BigDecimal`，或以「分」為單位存整數。
- **購物車要不要扣庫存？** 不扣。加入購物車只是意向，扣庫存在下單那一刻並且要加鎖（見「下單防超賣」）。熱門搶購時可考慮「加入購物車後保留 N 分鐘」，但要處理過期釋放。
- **運費規則變多怎麼辦？** 例如離島加價、冷藏冷凍分開計算，可用策略模式，每種規則一個實作，依地址或商品類型選擇。
