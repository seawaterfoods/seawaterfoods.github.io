# 訂單狀態機

訂單有五個狀態，哪些狀態可以轉到哪些狀態、由誰來轉，都寫在一張表裡。任何地方要改狀態都必須經過 `transitionOrder()`，不能直接改欄位。

## 流程

```mermaid
stateDiagram-v2
  [*] --> 待付款: 下單（扣庫存）
  待付款 --> 已付款: 付款成功 / 管理員確認轉帳
  待付款 --> 已取消: 本人 / 管理員（回補庫存）
  已付款 --> 已出貨: 管理員
  已付款 --> 已取消: 管理員退款（回補庫存）
  已出貨 --> 已完成: 管理員
  已完成 --> [*]
  已取消 --> [*]
```

每次轉換都會：

```mermaid
flowchart LR
  A["檢查目前狀態 → 目標狀態<br/>是否在轉換表內"] --> B["檢查操作者類型<br/>owner / admin / payment / system"]
  B --> C["取消時回補庫存"]
  C --> D["更新 status、寫入 history"]
  D --> E["發布 order:status 事件<br/>（出貨通知信）"]
```

## 本站實作

轉換表（`backend/core/modules/orders.js`）：

```js
var TRANSITIONS = {
  '待付款': { '已付款': ['payment', 'admin'], '已取消': ['owner', 'admin', 'system'] },
  '已付款': { '已出貨': ['admin'],            '已取消': ['admin'] },
  '已出貨': { '已完成': ['admin'] }
  // 已完成、已取消為終態，沒有出口
};
```

唯一的狀態變更入口：

```js
ctx.transitionOrder = function (orderId, to, actor, note) {
  return ctx.withLock(function () {
    var o = ctx.find('orders', 'order_id', orderId);
    var allowed = (TRANSITIONS[o.status] || {})[to];
    if (!allowed) throw ctx.error('CONFLICT', '訂單目前為「' + o.status + '」，不能改為「' + to + '」');
    if (allowed.indexOf(actor.type) < 0) throw ctx.error('FORBIDDEN', '沒有權限');
    if (to === '已取消') restoreStock(orderId);
    history.push({ status: to, at: now, by: actor.name, note: note });
    ctx.repo.update('orders', 'order_id', orderId, { status: to, history: JSON.stringify(history) });
  });
  // 鎖外發布事件
};
```

回傳給前端的訂單會附上 `next`（目前可轉換的狀態），後台的按鈕依此顯示，前後端規則一致。

`history` 欄位保留每一次轉換的時間、操作者與備註，就是訂單卡片下方的時間軸。

## Java 對照

用 enum 表達狀態與合法轉換：

```java
public enum OrderStatus {
    PENDING_PAYMENT, PAID, SHIPPED, COMPLETED, CANCELLED;

    private static final Map<OrderStatus, Map<OrderStatus, Set<ActorType>>> RULES = Map.of(
            PENDING_PAYMENT, Map.of(PAID, Set.of(ActorType.PAYMENT, ActorType.ADMIN),
                                    CANCELLED, Set.of(ActorType.OWNER, ActorType.ADMIN, ActorType.SYSTEM)),
            PAID, Map.of(SHIPPED, Set.of(ActorType.ADMIN), CANCELLED, Set.of(ActorType.ADMIN)),
            SHIPPED, Map.of(COMPLETED, Set.of(ActorType.ADMIN)));

    public void checkTransition(OrderStatus to, ActorType actor) {
        var allowed = RULES.getOrDefault(this, Map.of()).get(to);
        if (allowed == null) throw new ShopException(ErrorCode.CONFLICT, "不能從 %s 改為 %s".formatted(this, to));
        if (!allowed.contains(actor)) throw new ShopException(ErrorCode.FORBIDDEN, "沒有權限");
    }

    public Set<OrderStatus> next() { return RULES.getOrDefault(this, Map.of()).keySet(); }
}
```

狀態變更封裝在 Entity 裡（充血模型），外部不能直接 `setStatus`：

```java
@Entity
public class Order {
    @Enumerated(EnumType.STRING) private OrderStatus status;
    @Version private long version;                       // 防止兩個管理員同時改
    @OneToMany(mappedBy = "order", cascade = CascadeType.ALL)
    private List<OrderHistory> history = new ArrayList<>();

    public void transitionTo(OrderStatus to, Actor actor, String note) {
        status.checkTransition(to, actor.type());
        history.add(new OrderHistory(this, status, to, actor.name(), note));
        this.status = to;
        registerEvent(new OrderStatusChanged(orderId, to));   // AbstractAggregateRoot
    }
}
```

流程更複雜時可以用 Spring Statemachine，但多數電商訂單用 enum + 轉換表就夠清楚。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `TRANSITIONS` 物件 | `enum` + `Map` / Spring Statemachine | 合法轉換集中定義 |
| `transitionOrder()` 唯一入口 | Entity 的 `transitionTo()`（充血模型） | 禁止任意 `setStatus` |
| 操作者類型 `actor.type` | `ActorType` + 權限 | 誰可以觸發 |
| `history` JSON 欄位 | `order_history` 表 | 稽核軌跡 |
| `withLock` | `@Version` 樂觀鎖 | 防止同時修改 |
| `publish('order:status')` | `ApplicationEvent` / `registerEvent` | 觸發通知 |
| 回傳 `next` | `status.next()` | 前端依後端規則顯示按鈕 |

## 面試重點

- **為什麼要狀態機？** 沒有集中規則時，「已出貨的訂單被取消」「已取消的訂單又被付款」這類錯誤很難避免，而且規則散落各處，改一個地方漏一個地方。
- **終態不可逆**：已完成、已取消沒有出口。真的要「退貨」應該建立新的退貨單，而不是把訂單改回去，這樣帳務才對得起來。
- **付款與取消的競態**：使用者在付款頁刷卡的同時，系統逾時自動取消訂單。兩個操作都走 `transitionOrder` 並在鎖內檢查目前狀態，後到的會因為狀態已改變而失敗。金流實務上還要處理「已扣款但訂單已取消」，需要自動退款與對帳。
- **稽核軌跡**：每次狀態變更記錄時間、操作者、原因，客訴與對帳時才查得到。交易卡在中間態（例如 Pending）時，也要靠這些紀錄判斷該重新確認還是補做哪一步。
