# Cart and shipping

The cart lives only in the browser's localStorage and holds just product IDs and quantities. The total the frontend shows is for display only. **When the order is placed, the backend recalculates it from database prices.**

## Flow

```mermaid
sequenceDiagram
  participant U as User
  participant C as Cart (frontend)
  participant LS as localStorage
  participant S as Backend createOrder
  U->>C: Add a product
  C->>C: Check qty ≤ stock the frontend knows about
  C->>LS: Save {P001: 2, P005: 1}
  U->>C: Check out
  C->>S: items: [{product_id, qty}] (no prices)
  S->>S: Compute subtotal and shipping from database prices
  S->>S: Check stock again inside the lock
  S-->>C: Order created with the backend's amounts
```

## Implementation

The frontend stores only IDs and quantities:

```js
// projects/shop/js/ui-cart.js
var cart = UI.store('swf_cart') || {};        // { "P001": 2, "P005": 1 }

function totals() {                            // for display
  var sub = items().reduce(function (s, it) { return s + it.product.price * it.qty; }, 0);
  var fee = sub === 0 || sub >= ship.freeThreshold ? 0 : ship.fee;
  return { sub: sub, ship: fee, total: sub + fee };
}
```

After products reload, the cart corrects itself: unlisted or out-of-stock items are removed, and quantities above stock are capped.

```js
function reconcile() {
  Object.keys(cart).forEach(function (id) {
    var p = Catalog.byId(id);
    if (!p || p.stock <= 0) delete cart[id];
    else if (cart[id] > p.stock) cart[id] = p.stock;
  });
}
```

The shipping rule comes from the backend's `shopInfo` (free over NT$1,500, otherwise NT$160); the frontend doesn't hard-code it. The backend's calculation when placing an order:

```js
// backend/core/modules/orders.js (excerpt)
var subtotal = 0;
lines.forEach(function (l) { subtotal += Number(product.price) * l.qty; });  // database price
var shipping = subtotal >= ctx.config.freeShipping ? 0 : ctx.config.shippingFee;
```

## Java Equivalent

Pricing lives in backend domain objects and uses integers or `BigDecimal`, never `double`:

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
                .mapToInt(l -> products.get(l.productId()).getPrice() * l.qty())   // trust only database prices
                .sum();
        return new Quote(subtotal, shippingPolicy.feeFor(subtotal));
    }
}
```

To sync a member's cart across devices, store it in Redis:

```java
// key: cart:{userId}, a hash of productId → qty, expiring after 30 days
redisTemplate.opsForHash().increment("cart:" + userId, productId, 1);
redisTemplate.expire("cart:" + userId, Duration.ofDays(30));
```

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| localStorage cart | Frontend state / Redis hash | Guests in the frontend, members can be server-side |
| Send only `product_id` + `qty` | `CartLine` record | The client never sets prices |
| Backend recalculates | `PricingService` | The server's price wins |
| Shipping rule from the API | `ShippingPolicy` + config | One place for the rule |
| Whole-number amounts | `int` (in dollars) / `BigDecimal` | Avoid floating-point errors |
| `reconcile()` | Re-quote before checkout | Handle price or stock changes |

## Interview Points

- **Why not trust frontend prices?** Anyone can edit a request with DevTools or curl. If the backend used the client's amount, you could buy scallops for NT$1. That's a business logic flaw in OWASP terms.
- **Why not double for money?** `0.1 + 0.2 != 0.3`. New Taiwan dollars have no decimals, so integers work; currencies with decimals use `BigDecimal` or integers in cents.
- **Should adding to the cart reserve stock?** No. A cart is just intent; stock is taken at the moment of ordering, under a lock (see "Overselling protection"). For flash sales you might hold items for N minutes after adding them, but then you must release expired holds.
- **What if shipping rules multiply?** Outlying islands, chilled vs. frozen, and so on: use the strategy pattern, one implementation per rule, chosen by address or product type.
