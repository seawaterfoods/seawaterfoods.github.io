# Roles and permissions (RBAC)

There are three kinds of caller: guests, members (`member`) and admins (`admin`). Each action declares the access it needs when it's registered, and the single entry point checks it, so handlers don't repeat the check.

There are also data-level permissions: a member can only see their own orders, which the handler checks by owner.

## Flow

```mermaid
flowchart TB
  A["Request {action, token}"] --> B{"Look up access in the route table"}
  B -- public --> P["Run it<br/>(attach user if the token is valid)"]
  B -- member --> C{"Valid token?"}
  C -- no --> E401["401 Please log in"]
  C -- yes --> M["Run handler(req, user)"]
  B -- admin --> D{"Valid token?"}
  D -- no --> E401
  D -- yes --> F{"role === admin?"}
  F -- no --> E403["403 Admin access required"]
  F -- yes --> M
  M --> O{"Does the data belong to this user?<br/>(e.g. order lookup)"}
  O -- no --> E404["404 Order not found"]
  O -- yes --> OK["Return the data"]
```

## Implementation

Declarative access:

```js
ctx.route('shopInfo',         'public', handler);   // anyone
ctx.route('myOrders',         'member', handler);   // must be logged in
ctx.route('adminSetStatus',   'admin',  handler);   // must be an admin
```

One central check (`backend/core/service.js`):

```js
var user = req.token ? authenticator(req.token, route.access !== 'public') : null;
if (route.access === 'member' && !user) throw ctx.error('UNAUTHORIZED', 'Please log in first');
if (route.access === 'admin' || route.access === 'admin-write') {
  if (!user) throw ctx.error('UNAUTHORIZED', 'Please log in first');
  if (!ctx.isAdmin(user)) throw ctx.error('FORBIDDEN', 'Admin access required');   // admin or demo-admin
  if (route.access === 'admin-write' && !ctx.isFullAdmin(user)) throw ctx.error('FORBIDDEN', 'The Live demo admin is read-only');
}
```

Data-level access (object ownership):

```js
// members can only cancel their own orders
if (order.user_id !== user.id && user.role !== 'admin') {
  throw ctx.error('NOT_FOUND', 'Order not found');   // 404, not 403: don't reveal that the order exists
}
```

**The frontend only hides; the backend blocks.** Members don't see the admin button, but even calling `adminOrders` directly through the API returns 403. You can see it in the 🛠 API log.

The role comes from the JWT's `role` claim. In the demo data only `admin@seawater.example` is an admin; new sign-ups are always `member`, and the frontend can't choose a role.

**Read-only demo admin in Live mode (demo-admin)**: Live is a public site and the demo admin's credentials are printed on the login form, so the GAS side turns on `config.readOnlyAdmin` and every admin becomes `demo-admin`. The role is lowered when the token is issued and again when it is verified, so tokens issued before the deploy are read-only too. Routes gain an `admin-write` level:

```js
ctx.route('adminOrders',    'admin',       handler);  // admin and demo-admin can read (personal data masked for demo-admin)
ctx.route('adminSetStatus', 'admin-write', handler);  // full admin only
// service.js
if (route.access === 'admin-write' && !ctx.isFullAdmin(user)) throw ctx.error('FORBIDDEN', 'Live 示範管理員為唯讀，不能修改資料');
```

The one exception is the **owner account**: its email and password live only in GAS Script Properties (`OWNER_EMAIL`, `OWNER_PASSWORD`). Login checks them directly, the issued token has `sub` `U-OWNER`, and the downgrade skips it. Without an owner configured, a token claiming `U-OWNER` is still read-only, and nobody can register the owner email.

In browser Demo mode the data lives only on your own machine, so the setting stays off and the admin keeps full access.

## Java Equivalent

URL level:

```java
.authorizeHttpRequests(a -> a
        .requestMatchers(HttpMethod.GET, "/api/products/**").permitAll()
        .requestMatchers("/api/admin/**").hasRole("ADMIN")
        .anyRequest().authenticated())
```

Method level (`@EnableMethodSecurity`):

```java
@RestController
@RequestMapping("/api/admin/orders")
@PreAuthorize("hasRole('ADMIN')")
public class AdminOrderController {

    @PatchMapping("/{orderId}/status")
    public OrderDto setStatus(@PathVariable String orderId, @RequestBody @Valid StatusRequest req) {
        return orderService.transition(orderId, req.status(), Actor.ADMIN);
    }
}
```

Data level:

```java
@GetMapping("/api/orders/{orderId}")
public OrderDto get(@PathVariable String orderId, @AuthenticationPrincipal Jwt jwt) {
    return orderRepository.findByOrderIdAndUserId(orderId, jwt.getSubject())   // the owner is part of the query
            .map(OrderDto::from)
            .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "Order not found"));
}

// or call a custom bean from SpEL
@PreAuthorize("hasRole('ADMIN') or @orderGuard.isOwner(#orderId, authentication)")
public OrderDto get(String orderId) { ... }
```

With many roles, switch to permissions:

```java
// ROLE_ADMIN has order:write, product:write…; checks look at permissions, not roles
@PreAuthorize("hasAuthority('order:write')")
```

## Concept Mapping

| This site | Spring Security | Notes |
|---|---|---|
| `ctx.route(name, 'admin', fn)` | `@PreAuthorize("hasRole('ADMIN')")` | Declarative access |
| Central check in service.handle | `AuthorizationFilter` | In one place, not scattered through business code |
| 401 `UNAUTHORIZED` | `AuthenticationEntryPoint` | Identity unknown |
| 403 `FORBIDDEN` | `AccessDeniedHandler` | Identity known, permission missing |
| `order.user_id !== user.id` | `findByOrderIdAndUserId` / `@PostAuthorize` | Object-level authorization |
| 404 instead of 403 | Same | Don't reveal whether a resource exists |
| JWT `role` claim | `GrantedAuthority` | Where the role comes from |

## Interview Points

- **401 vs. 403:** 401 means "I don't know who you are" (not logged in or the token is invalid); 403 means "I know who you are, but you're not allowed".
- **IDOR (insecure direct object reference):** checking "logged in" isn't enough; you must check "is this record yours". Change the order number in a URL to someone else's and you see their address and phone. It's number one on the OWASP API Security Top 10 (BOLA).
- **Why hiding a button isn't access control:** frontend code and APIs are public, and anyone can call them with curl. Permissions must be checked on the backend.
- **The risk of putting the role in the JWT:** after a user is demoted, their old token is still admin until it expires. Sensitive actions can re-read the current role from the database, or tokens can be shorter-lived.
- **RBAC vs. ABAC:** RBAC decides by role; ABAC by attributes (department, time, data owner). In practice they're mixed: roles decide which features you can use, attributes decide which data you can see.
