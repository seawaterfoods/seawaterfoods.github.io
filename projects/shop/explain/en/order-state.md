# Order state machine

Orders have five states. Which state can move to which, and who may move it, is written in one table. Anything that changes a status must go through `transitionOrder()`; nobody edits the field directly.

The data keeps the Chinese status values: 待付款 (awaiting payment), 已付款 (paid), 已出貨 (shipped), 已完成 (completed), 已取消 (cancelled). They're translated only for display.

## Flow

```mermaid
stateDiagram-v2
  [*] --> AwaitingPayment: Order placed (stock taken)
  AwaitingPayment --> Paid: Payment approved / admin confirms transfer
  AwaitingPayment --> Cancelled: Owner / admin (stock restored)
  Paid --> Shipped: Admin
  Paid --> Cancelled: Admin refund (stock restored)
  Shipped --> Completed: Admin
  Completed --> [*]
  Cancelled --> [*]
```

Every transition:

```mermaid
flowchart LR
  A["Is current → target<br/>in the transition table?"] --> B["Check actor type<br/>owner / admin / payment / system"]
  B --> C["Restore stock when cancelling"]
  C --> D["Update status, append history"]
  D --> E["Publish order:status<br/>(shipping email)"]
```

## Implementation

The transition table (`backend/core/modules/orders.js`):

```js
var TRANSITIONS = {
  '待付款': { '已付款': ['payment', 'admin'], '已取消': ['owner', 'admin', 'system'] },
  '已付款': { '已出貨': ['admin'],            '已取消': ['admin'] },
  '已出貨': { '已完成': ['admin'] }
  // 已完成 (completed) and 已取消 (cancelled) are final: no way out
};
```

The only way to change status:

```js
ctx.transitionOrder = function (orderId, to, actor, note) {
  return ctx.withLock(function () {
    var o = ctx.find('orders', 'order_id', orderId);
    var allowed = (TRANSITIONS[o.status] || {})[to];
    if (!allowed) throw ctx.error('CONFLICT', 'The order is "' + o.status + '" and can’t change to "' + to + '"');
    if (allowed.indexOf(actor.type) < 0) throw ctx.error('FORBIDDEN', 'Not allowed');
    if (to === '已取消') restoreStock(orderId);
    history.push({ status: to, at: now, by: actor.name, note: note });
    ctx.repo.update('orders', 'order_id', orderId, { status: to, history: JSON.stringify(history) });
  });
  // publish the event outside the lock
};
```

Orders sent to the frontend include `next` (the states reachable now). Admin buttons are drawn from it, so frontend and backend share the same rules.

The `history` field keeps the time, actor and note of every transition; it's the timeline under each order card.

## Java Equivalent

An enum for states and legal transitions:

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
        if (allowed == null) throw new ShopException(ErrorCode.CONFLICT, "Can't change %s to %s".formatted(this, to));
        if (!allowed.contains(actor)) throw new ShopException(ErrorCode.FORBIDDEN, "Not allowed");
    }

    public Set<OrderStatus> next() { return RULES.getOrDefault(this, Map.of()).keySet(); }
}
```

The state change is encapsulated in the entity (a rich domain model), so outside code can't just call `setStatus`:

```java
@Entity
public class Order {
    @Enumerated(EnumType.STRING) private OrderStatus status;
    @Version private long version;                       // stops two admins editing at once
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

For more complex flows there's Spring Statemachine, but for most e-commerce orders an enum plus a transition table is clear enough.

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `TRANSITIONS` object | `enum` + `Map` / Spring Statemachine | Legal transitions in one place |
| `transitionOrder()` as the only entry | The entity's `transitionTo()` (rich model) | No arbitrary `setStatus` |
| Actor type `actor.type` | `ActorType` + permissions | Who can trigger it |
| `history` JSON field | `order_history` table | Audit trail |
| `withLock` | `@Version` optimistic lock | Prevent concurrent edits |
| `publish('order:status')` | `ApplicationEvent` / `registerEvent` | Trigger notifications |
| Return `next` | `status.next()` | The frontend draws buttons from backend rules |

## Interview Points

- **Why a state machine?** Without central rules, bugs like "a shipped order got cancelled" or "a cancelled order got paid" are hard to avoid, and rules scatter so that fixing one place misses another.
- **Final states are irreversible:** completed and cancelled have no way out. A real return should create a new return record rather than move the order back, so the accounts reconcile.
- **Payment vs. cancellation race:** a user pays on the payment page while the system auto-cancels on timeout. Both go through `transitionOrder` and check the current status inside the lock, so whichever arrives second fails because the status has changed. Real payment systems also have to handle "charged, but the order is cancelled" with automatic refunds and reconciliation.
- **Audit trail:** recording time, actor and reason for every change is what makes complaints and reconciliation traceable. When a transaction is stuck in an intermediate state (such as pending), those records tell you whether to re-check or redo a step.
