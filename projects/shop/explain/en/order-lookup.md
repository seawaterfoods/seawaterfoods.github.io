# Order lookup and data access control

Logged-in members see "My orders"; guests look up an order with its number and the mobile used to place it. The key point: **nobody can see someone else's order**, and error messages must not reveal whether an order exists.

## Flow

```mermaid
flowchart TB
  A["Lookup request"] --> B{"Logged in?"}
  B -- member --> C["myOrders:<br/>WHERE user_id = token.sub"]
  B -- guest --> D["lookupOrder:<br/>order_id + phone"]
  D --> E{"Order exists<br/>and mobile matches?"}
  E -- no --> F["404 Order not found, check the number and mobile<br/>(same message for missing order or wrong mobile)"]
  E -- yes --> G["Return the order<br/>mobile masked, no address"]
  C --> H["Return the full order"]
```

## Implementation

The ownership check lives in one function shared by lookup, cancel and pay:

```js
// backend/core/modules/orders.js
ctx.loadOwnedOrder = function (orderId, user, phone) {
  var o = ctx.find('orders', 'order_id', orderId);
  var ok = o && (
    (user && (o.user_id === user.id || user.role === 'admin')) ||   // the member or an admin
    (phone && String(o.phone) === String(phone))                    // guest: mobile matches
  );
  if (!ok) throw ctx.error('NOT_FOUND', 'Order not found. Check the order number and mobile.');
  return o;
};
```

Guest lookups hide sensitive data:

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

Member lookups filter by the user ID inside the token, so the frontend can't choose whose orders to read:

```js
ctx.route('myOrders', 'member', function (req, user) {
  return { orders: ctx.repo.list('orders').filter(function (o) { return o.user_id === user.id; }) };
});
```

Order numbers are `SW` + date + 4 random hex digits, e.g. `SW20261205A3F9`. They aren't sequential, so you can't work out someone else's from your own.

**Stopping order-number guessing**: lookup, cancel and pay with a mobile number all go through `loadOwnedOrder`. Ten wrong guesses for the same mobile within 15 minutes return 429, and order numbers are `SW + date + 8 hex digits` (about 4.3 billion per day), so they can't be guessed.

## Java Equivalent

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

@PostMapping("/api/orders/lookup")        // POST keeps the mobile number out of URLs and access logs
public OrderDto lookup(@Valid @RequestBody LookupRequest req) {
    return orderRepository.findByOrderIdAndPhone(req.orderId(), req.phone())
            .map(OrderDto::masked)
            .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "Order not found. Check the order number and mobile."));
}
```

```java
// Masking: a custom Jackson serializer lets the DTO handle it automatically
public record MaskedOrderDto(String orderId,
                             @JsonSerialize(using = PhoneMaskSerializer.class) String phone,
                             OrderStatus status, int total) {}
```

Lookup APIs invite brute-force guessing, so add rate limiting:

```java
@RateLimiter(name = "orderLookup")        // Resilience4j, or per-IP limits at the API gateway
public OrderDto lookup(...) { ... }
```

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `loadOwnedOrder()` | `findByOrderIdAndUserId` / `@PostAuthorize` | Object-level authorization (prevents IDOR) |
| Same message for "missing" and "not yours" | Always 404 | Prevents enumeration |
| `maskPhone()` | Custom `JsonSerializer` / DTO mapping | Minimal disclosure |
| Random order numbers | UUID / Snowflake + public number | Unpredictable |
| Mobile sent by POST | Same | Personal data stays out of URLs and logs |
| (not implemented) rate limit | Resilience4j `@RateLimiter` / gateway | Stops brute-force guessing |

## Interview Points

- **IDOR / BOLA:** whenever an API takes an object ID as a parameter, check that the object belongs to the caller. It's one of the most common and serious API flaws.
- **Why 404 instead of 403?** A 403 tells an attacker "this order exists, it just isn't yours", which helps confirm valid numbers.
- **The risk of sequential IDs:** `ORD000123` reveals daily order volume and makes trying them one by one easy. Public IDs should be unpredictable; internally an auto-increment key can still be the primary key for indexing.
- **Minimal disclosure:** a guest only needs the status and items, not the full address and phone. Logs should mask personal data too.
