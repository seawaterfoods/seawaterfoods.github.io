# 查詢訂單與資料存取控制

會員登入後可以看「我的訂單」；訪客則用「訂單編號＋下單手機」查詢。重點在於：**任何人都不能看到別人的訂單**，而且錯誤訊息不能透露訂單是否存在。

## 流程

```mermaid
flowchart TB
  A["查詢請求"] --> B{"有登入？"}
  B -- 會員 --> C["myOrders：<br/>WHERE user_id = token.sub"]
  B -- 訪客 --> D["lookupOrder：<br/>order_id + phone"]
  D --> E{"訂單存在<br/>且手機相符？"}
  E -- 否 --> F["404 查無此訂單，請確認訂單編號與手機<br/>（不存在、手機錯誤都回這句）"]
  E -- 是 --> G["回傳訂單<br/>手機遮罩、不含地址"]
  C --> H["回傳完整訂單"]
```

## 本站實作

擁有者檢查集中在一個函式，查詢、取消、付款都共用：

```js
// backend/core/modules/orders.js
ctx.loadOwnedOrder = function (orderId, user, phone) {
  var o = ctx.find('orders', 'order_id', orderId);
  var ok = o && (
    (user && (o.user_id === user.id || user.role === 'admin')) ||   // 會員本人或管理員
    (phone && String(o.phone) === String(phone))                    // 訪客：手機相符
  );
  if (!ok) throw ctx.error('NOT_FOUND', '查無此訂單，請確認訂單編號與手機');
  return o;
};
```

訪客查詢時隱藏敏感資料：

```js
ctx.orderView = function (o, opt) {
  return {
    phone:   opt.full ? o.phone : maskPhone(o.phone),   // 0912***678
    address: opt.full ? o.address : '',
    email:   opt.full ? o.email : '',
    ...
  };
};
```

會員查詢直接用 token 裡的使用者 ID 過濾，前端無法指定要查誰：

```js
ctx.route('myOrders', 'member', function (req, user) {
  return { orders: ctx.repo.list('orders').filter(function (o) { return o.user_id === user.id; }) };
});
```

訂單編號格式 `SW` + 日期 + 4 碼隨機十六進位，例如 `SW20261205A3F9`，不是流水號，無法從自己的編號推算別人的。

**防止逐一猜訂單編號**：以手機驗證的查單、取消、付款共用 `loadOwnedOrder`。同一支手機 15 分鐘內猜錯 10 次就回 429；訂單編號是 `SW + 日期 + 8 位 hex`，每天約 43 億種，猜不到。

## Java 對照

```java
public interface OrderRepository extends JpaRepository<Order, String> {
    List<Order> findTop20ByUserIdOrderByCreatedAtDesc(String userId);
    Optional<Order> findByOrderIdAndPhone(String orderId, String phone);
}

@GetMapping("/api/orders/mine")
public List<OrderDto> mine(@AuthenticationPrincipal Jwt jwt) {
    return orderRepository.findTop20ByUserIdOrderByCreatedAtDesc(jwt.getSubject())
            .stream().map(OrderDto::full).toList();
}

@PostMapping("/api/orders/lookup")        // 用 POST，避免手機號碼出現在網址與存取紀錄
public OrderDto lookup(@Valid @RequestBody LookupRequest req) {
    return orderRepository.findByOrderIdAndPhone(req.orderId(), req.phone())
            .map(OrderDto::masked)
            .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "查無此訂單，請確認訂單編號與手機"));
}
```

```java
// 遮罩：可以用 Jackson 自訂序列化器，讓 DTO 自動處理
public record MaskedOrderDto(String orderId,
                             @JsonSerialize(using = PhoneMaskSerializer.class) String phone,
                             OrderStatus status, int total) {}
```

查單 API 容易被暴力猜測，可加上限流：

```java
@RateLimiter(name = "orderLookup")        // Resilience4j，或在 API Gateway 依 IP 限流
public OrderDto lookup(...) { ... }
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `loadOwnedOrder()` | `findByOrderIdAndUserId` / `@PostAuthorize` | 物件層級授權（防 IDOR） |
| 不存在與無權限同一訊息 | 統一回 404 | 防列舉 |
| `maskPhone()` | 自訂 `JsonSerializer` / DTO 轉換 | 最小揭露 |
| 隨機訂單編號 | UUID / Snowflake + 對外編號 | 不可預測 |
| 用 POST 送手機 | 同上 | 個資不進 URL 與 log |
| （未實作）限流 | Resilience4j `@RateLimiter` / Gateway | 防暴力猜測 |

## 面試重點

- **IDOR / BOLA**：只要 API 接受「物件 ID」當參數，就要檢查這個 ID 是不是屬於呼叫者。這是最常見也最嚴重的 API 漏洞之一。
- **為什麼回 404 而不是 403？** 403 等於告訴攻擊者「這筆訂單存在，只是不是你的」，可以拿來確認有效編號。
- **流水號的風險**：`ORD000123` 可以推算出每天訂單量，也方便逐一嘗試。對外編號應該不可預測；內部仍可用自增主鍵當 PK 以利索引。
- **最小揭露原則**：訪客只需要知道訂單狀態與品項，不需要看到完整地址與電話。日誌（log）中也要遮罩個資。
