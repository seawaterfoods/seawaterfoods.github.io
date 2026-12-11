# Placing orders: no overselling, idempotent

Placing an order is the most error-prone part of the system. Three problems are handled here:

1. **Overselling:** 3 left and 5 people order at once. All 5 must not succeed.
2. **Duplicate orders:** the network times out and the user presses again. That must not create two orders.
3. **Tampered prices:** the backend always computes amounts from database prices.

After checkout, expand "🔁 Try idempotency" to send again with the same requestId; you get the same order back.

## Flow

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant S as createOrder
  participant L as LockService
  participant DB as Sheets
  B->>S: {requestId:"co-xxx", items, delivery details}
  S->>S: Validate input (outside the lock, to hold it briefly)
  S->>L: waitLock(10 s)
  L-->>S: lock acquired
  S->>DB: Any order with request_id = co-xxx?
  alt Already exists (resend)
    DB-->>S: yes
    S-->>B: Return the original order, duplicated:true
  else First time
    S->>DB: Read current stock, check each line
    alt Any product short
      S-->>B: 409 out of stock (nothing deducted)
    else All available
      S->>DB: Deduct stock, write lines, write the order
      S->>DB: SpreadsheetApp.flush()
    end
  end
  S->>L: releaseLock()
  S->>S: Publish order:created (email), outside the lock
  S-->>B: {order, duplicated:false}
```

What happens without a lock (a race condition):

```mermaid
sequenceDiagram
  participant A as Request A
  participant DB as Stock = 1
  participant B as Request B
  A->>DB: reads stock 1
  B->>DB: reads stock 1
  A->>DB: 1 ≥ 1, writes 0
  B->>DB: 1 ≥ 1, writes 0
  Note over DB: 2 sold, only 1 existed
```

## Implementation

```js
// backend/core/modules/orders.js (excerpt)
ctx.route('createOrder', 'public', function (req, user) {
  var requestId = ctx.text(req.requestId, 'requestId', { max: 64, pattern: /^[\w-]+$/ });
  var lines = parseItems(req.items);          // validate, merge duplicate lines
  // ...validate delivery details...

  var created = ctx.withLock(function () {
    // 1. Idempotency
    var dup = ctx.find('orders', 'request_id', requestId);
    if (dup) return { order: dup, duplicated: true };

    // 2. Check everything first, then deduct (never discover a shortage halfway)
    var products = lines.map(function (l) {
      var p = ctx.find('products', 'id', l.product_id);
      if (Number(p.stock) < l.qty) throw ctx.error('CONFLICT', '"' + p.name + '" is out of stock');
      return p;
    });

    // 3. Deduct stock, price from the database
    lines.forEach(function (l, i) {
      ctx.repo.update('products', 'id', products[i].id, { stock: products[i].stock - l.qty });
      subtotal += Number(products[i].price) * l.qty;
    });

    // 4. Write the lines first, the order header last
    ...
  });

  ctx.publish('order:created', { order: view });   // outside the lock: email is slow
});
```

The GAS lock (`backend/gas/integrations.js`):

```js
var _gasLockDepth = 0;

function gasLock(repo) {
  return function (fn) {
    // Re-entrant: when createOrder holds the lock, transitionOrder calling withLock must not block itself
    if (_gasLockDepth > 0) { _gasLockDepth++; try { return fn(); } finally { _gasLockDepth--; } }

    var lock = LockService.getScriptLock();       // one lock for the whole project
    if (!lock.tryLock(10000)) throw new ShopError('TOO_MANY_REQUESTS', 'Lots of orders right now, try again shortly');
    _gasLockDepth = 1;
    try {
      repo.clearCache();                           // re-read after acquiring the lock, never use stale data
      return fn();
    } finally {
      SpreadsheetApp.flush();                      // make sure writes land before releasing
      _gasLockDepth = 0;
      lock.releaseLock();
    }
  };
}
```

**How the frontend makes the requestId** (`js/ui-checkout.js`): it's created when checkout opens and kept in sessionStorage, reused when a failed send is retried, and cleared only on success.

```js
function requestId() {
  var id = sessionStorage.getItem('swf_checkout_request');
  if (!id) { id = 'co-' + Date.now().toString(36) + '-' + random(); sessionStorage.setItem(..., id); }
  return id;
}
```

**Tests** (`tools/tests/orders.test.mjs`): "3 in stock, 5 people buy 1 each, only 3 succeed", "resending the same requestId deducts stock once", and "when stock is short the whole order fails, nothing is partly deducted".

**Personal data on an idempotent replay**: when a requestId has been seen before, only the original customer (same member or same mobile) gets the full delivery details; anyone else gets the masked view. The frontend generates requestId with `crypto.getRandomValues`.

**Stopping stock from being locked up (Live mode)**: unpaid orders hold stock, so someone could place many orders and never pay. The GAS side adds three limits: at most 30 new orders per 10 minutes site-wide (GAS can't see visitor IPs, so the limit is global), at most 3 unpaid orders per mobile, and an hourly trigger that cancels orders unpaid for more than 2 hours as `system` and returns the stock (`expirePendingOrders`).

## Java Equivalent

Option 1: **a conditional update** (simplest and most common: one SQL statement checks and deducts)

```java
public interface ProductRepository extends JpaRepository<Product, String> {
    @Modifying
    @Query("UPDATE Product p SET p.stock = p.stock - :qty WHERE p.id = :id AND p.stock >= :qty")
    int deductStock(@Param("id") String id, @Param("qty") int qty);   // 0 means out of stock
}

@Transactional
public OrderDto create(CreateOrderRequest req, String idempotencyKey, Long userId) {
    // Idempotency: idempotency_key has a unique index
    var existing = orderRepository.findByIdempotencyKey(idempotencyKey);
    if (existing.isPresent()) return OrderDto.duplicated(existing.get());

    int subtotal = 0;
    var order = Order.pending(userId, req.customer(), req.payment(), idempotencyKey);
    for (var line : req.items()) {
        if (productRepository.deductStock(line.productId(), line.qty()) == 0) {
            throw new ShopException(ErrorCode.CONFLICT, "Out of stock: " + line.productId());
            // RuntimeException → the whole transaction rolls back, earlier deductions included
        }
        var p = productRepository.getReferenceById(line.productId());
        order.addItem(p, line.qty());                      // price from the database
        subtotal += p.getPrice() * line.qty();
    }
    order.setTotals(subtotal, shippingPolicy.feeFor(subtotal));

    try {
        orderRepository.saveAndFlush(order);
    } catch (DataIntegrityViolationException e) {         // two resends at once: the unique index stops the second
        return OrderDto.duplicated(orderRepository.findByIdempotencyKey(idempotencyKey).orElseThrow());
    }
    events.publishEvent(new OrderCreatedEvent(order.getOrderId()));
    return OrderDto.from(order);
}
```

Option 2: **a pessimistic lock** (lock the rows, then check; for complex logic)

```java
@Lock(LockModeType.PESSIMISTIC_WRITE)                    // SELECT ... FOR UPDATE
@Query("SELECT p FROM Product p WHERE p.id IN :ids ORDER BY p.id")   // fixed order avoids deadlocks
List<Product> findAllForUpdate(@Param("ids") List<String> ids);
```

Option 3: **an optimistic lock** (fast when conflicts are rare; retry on failure)

```java
@Entity
public class Product {
    @Id private String id;
    private int stock;
    @Version private long version;        // UPDATE ... WHERE id = ? AND version = ?, else OptimisticLockException
}
```

Email goes out only after the transaction commits:

```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
@Async
public void onOrderCreated(OrderCreatedEvent e) { mailService.sendOrderCreated(e.orderId()); }
```

## Concept Mapping

| This site (GAS) | Java / Spring | Notes |
|---|---|---|
| `LockService.getScriptLock()` | `@Transactional` + row locks / conditional UPDATE | GAS has no transactions, only a global lock |
| One global lock | Row-level locks (only the products involved) | Coarse here: one order at a time |
| `tryLock(10000)` timeout | `lock_timeout` / `@QueryHints` timeout | Fail after a while, never wait forever |
| Check everything, then deduct | Transaction rollback | GAS can't roll back, so ordering prevents half-written state |
| `request_id` column + lookup inside the lock | `Idempotency-Key` header + unique index | Idempotency |
| `SpreadsheetApp.flush()` | `saveAndFlush()` / commit | Make sure writes land |
| `publish('order:created')` outside the lock | `@TransactionalEventListener(AFTER_COMMIT)` | Slow work stays out of the lock and transaction |
| Multiple servers | Redis distributed lock (Redisson) / database locks | GAS's script lock already spans instances |

## Interview Points

- **Ways to prevent overselling and their trade-offs:** a conditional UPDATE (`stock >= qty`) is simplest and fast; pessimistic locks suit "read, decide something complex, then write"; optimistic locks suit low contention; flash sales preload stock into Redis, deduct atomically with `DECR` or a Lua script, then write back to the database asynchronously.
- **Why idempotency matters:** retries at the network layer (users pressing again, frontend auto-retries, gateways resending) will happen. APIs with side effects, such as orders, payments and refunds, must survive resends. Payment providers also resend notifications; the usual approach is a unique key on the transaction ID and returning success if the state is already final.
- **Who creates the idempotency key:** the client (as here), and the server remembers "this key was handled, and here's the result". Keys need a clear lifetime (say 24 hours).
- **GAS limits:** no transactions or rollback, so the code deliberately checks everything, then writes everything, with the order header last. If GAS times out halfway, orphan lines may remain, but there's never an order without lines. A database transaction avoids this entirely, which is why I'd recommend an RDBMS for a real system.
- **Hold locks briefly:** validation and email happen outside the lock; inside it, only reading stock and writing.
