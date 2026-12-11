# Admin: order workflow and products

After one-click login as "🧰 Admin", "🧰 Admin" appears at the top right. It opens on the "📊 Overview" dashboard (see "Dashboard"), and from there you can move orders through the state machine, add, edit and unlist products, view the mail log, reset the demo data, and run a concurrent order test.

Every admin API is registered with `admin` access, so a regular member calling the API directly gets 403.

## Flow

```mermaid
sequenceDiagram
  participant A as Admin
  participant UI as Admin page
  participant S as adminSetStatus
  participant O as transitionOrder
  participant N as notify module
  A->>UI: Click "→ Shipped"
  UI->>S: {order_id, status:"已出貨", token}
  S->>S: Route check role = admin
  S->>O: transitionOrder(id, "已出貨", {type:"admin"})
  O->>O: Check the state machine inside the lock, write history
  O-->>S: updated order
  O->>N: publish order:status
  N->>N: write outbox, send the shipping email
  S-->>UI: {order}
  UI->>UI: Redraw buttons from order.next
```

A product's lifecycle:

```mermaid
stateDiagram-v2
  [*] --> Listed: add product
  Listed --> Listed: edit price, stock
  Listed --> Unlisted: unlist (soft delete)
  Unlisted --> Listed: tick "Listed" when editing
```

## Implementation

Admin buttons aren't hard-coded; they're built from the `next` field the backend returns:

```js
// js/ui-admin.js
var actions = o.next.map(function (st) {
  return '<button data-set-status="' + st + '">→ ' + T(st) + '</button>';
});
```

So the status rules exist in one place, the backend, and the frontend can't drift from them.

Saving a product (`backend/core/modules/admin.js`):

```js
ctx.route('adminSaveProduct', 'admin', function (req) {
  var data = {
    name: ctx.text(p.name, 'Name', { max: 40 }),
    price: ctx.int(p.price, 'Price', 1, 100000),
    stock: ctx.int(p.stock, 'Stock', 0, 9999),
    color: ctx.text(p.color, 'Color', { pattern: /^#[0-9a-fA-F]{6}$/ }),   // ends up in a style attribute, so validate it
    ...
  };
  return ctx.withLock(function () {
    if (p.id) return { product: ctx.repo.update('products', 'id', p.id, data) };
    data.id = nextId;
    ctx.repo.insert('products', data);
  });
});
```

Unlisting is a soft delete:

```js
ctx.route('adminDeleteProduct', 'admin', function (req) {
  ctx.repo.update('products', 'id', id, { active: false });   // never actually deleted
});
```

Order lines copy the product name and unit price when the order is placed (`order_items.name`, `price`), so past orders stay correct after a price change or unlisting.

Statistics (order count, revenue collected, counts per status, low-stock alerts) are computed live in `adminOrders`.

**Read-only in Live mode**: the Live demo admin (`demo-admin`) can see the dashboard, orders, products, chats and AI traces, but names keep only the first character, phones are masked, addresses and emails are not returned, and phones and emails inside chats and traces are masked. Changing order status, editing or delisting products, replying to customers and resetting data are all rejected by the backend through `admin-write`. Use Demo mode for full access.

## Java Equivalent

```java
@RestController
@RequestMapping("/api/admin")
@PreAuthorize("hasRole('ADMIN')")
@RequiredArgsConstructor
public class AdminController {
    private final OrderService orderService;
    private final ProductService productService;

    @GetMapping("/orders")
    public Page<AdminOrderDto> orders(@RequestParam(required = false) OrderStatus status,
                                      @RequestParam(required = false) String q, Pageable pageable) {
        return orderService.search(status, q, pageable);
    }

    @PatchMapping("/orders/{orderId}/status")
    public OrderDto setStatus(@PathVariable String orderId, @Valid @RequestBody StatusChange req,
                              @AuthenticationPrincipal Jwt admin) {
        return orderService.transition(orderId, req.status(), Actor.admin(admin.getClaim("name")), req.note());
    }

    @PostMapping("/products")
    public ProductDto create(@Valid @RequestBody ProductForm form) { return productService.create(form); }

    @PutMapping("/products/{id}")
    public ProductDto update(@PathVariable String id, @Valid @RequestBody ProductForm form) {
        return productService.update(id, form);
    }

    @DeleteMapping("/products/{id}")
    public void deactivate(@PathVariable String id) { productService.deactivate(id); }
}

public record ProductForm(
        @NotBlank @Size(max = 40) String name,
        @NotBlank String category,
        @Min(1) @Max(100_000) int price,
        @Min(0) @Max(9_999) int stock,
        @Pattern(regexp = "^#[0-9a-fA-F]{6}$") String color,
        @Size(max = 300) String description,
        boolean active) {}
```

Hibernate can handle soft deletes:

```java
@Entity
@SQLDelete(sql = "UPDATE product SET active = false WHERE id = ?")
@SQLRestriction("active = true")             // Hibernate 6.3+, queries skip unlisted products
public class Product { ... }
```

An audit trail of admin actions ("who changed what, when") can come from Spring Data Envers or AOP:

```java
@Audited                                      // Hibernate Envers keeps a version of every change
public class Product { ... }
```

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `ctx.route('admin…', 'admin')` | `@PreAuthorize("hasRole('ADMIN')")` | The whole console needs an admin |
| Buttons from `order.next` | Return `status.next()` to the frontend | Rules live only in the backend |
| `ctx.int()` / `ctx.text()` | `@Valid` + Bean Validation | Admin input needs validation too |
| `active: false` | `@SQLDelete` + `@SQLRestriction` | Soft delete |
| `order_items` copies name and price | Order line snapshot | Product changes don't affect history |
| `history` records the actor | Envers / AOP auditing | Who did what |
| Statistics computed live | SQL `GROUP BY` / report batches / materialized views | Pre-aggregate at scale |

## Interview Points

- **Admin input needs validation too:** admin accounts get stolen and admins make typos. The color field, for example, goes into a `style` attribute; without validation it's an XSS risk.
- **Why soft delete?** Orders and reports reference products; a hard delete breaks foreign keys or leaves holes in history. The cost is remembering `active = true` in every query, which is why framework-level filters are common.
- **Snapshot order lines:** copy the name, unit price and discount at order time. Storing only the product ID and looking it up later makes old order totals wrong after a price change.
- **Performance of admin statistics:** this site scans every order each time. With more data, switch to SQL aggregation, caching, or scheduled daily reports. First find the actual bottleneck, then decide between restructuring data, adding indexes, or precomputing.
