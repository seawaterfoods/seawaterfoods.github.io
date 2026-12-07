# Dashboard: live aggregates

Admins land on "📊 Overview" when they open the console. It puts today's numbers, things to do, the 7-day trend, best sellers, low stock and the AI agent's reply quality on one page. Clicking numbers like "Awaiting payment", "To ship" or "Waiting for an agent" jumps to the matching tab, and the orders tab applies the status filter automatically.

The design follows the "Overview" tab in [linyork/customer-service](https://github.com/linyork/customer-service)'s admin console.

## Flow

```mermaid
sequenceDiagram
  participant A as Admin
  participant UI as Overview tab
  participant D as adminDashboard
  participant R as Repository
  A->>UI: Open the console
  UI->>D: {token}
  D->>D: Route check role = admin
  D->>R: list orders / order_items / products / users
  D->>R: list chat_sessions / ai_traces
  D->>D: Group by Taipei date, rank best sellers, compute AI success rate
  D-->>UI: {today, todo, days, topProducts, chat, ai, ...}
  A->>UI: Click "To ship 3"
  UI->>UI: Switch to orders, filter.status = paid
```

## Implementation

One API returns everything the page needs; the frontend only lays it out (`backend/core/modules/admin.js`):

```js
ctx.route('adminDashboard', 'admin', function () {
  var today = ctx.nowText().slice(0, 10);                 // Taipei time YYYY-MM-DD
  var base = ctx.now().getTime() + 8 * 3600 * 1000;
  for (var i = 6; i >= 0; i--) {                          // create 7 empty buckets first, so days without orders show 0
    var d = new Date(base - i * 86400000).toISOString().slice(0, 10);
    byDay[d] = { date: d, orders: 0, revenue: 0 };
  }
  orders.forEach(function (o) {
    var d = String(o.created_at).slice(0, 10);            // created_at is a string; the first 10 chars are the date
    if (byDay[d]) { byDay[d].orders++; if (PAID[o.status]) byDay[d].revenue += Number(o.total); }
    if (o.status === S.PENDING) todo.toPay++;
    if (o.status === S.PAID) todo.toShip++;
  });
  ...
});
```

A few details:

- **Revenue counts only paid, shipped and completed orders:** awaiting-payment and cancelled orders aren't income, matching the "📦 Orders" tab.
- **Best sellers exclude cancelled orders:** they're aggregated from the name and amount snapshots in `order_items`, so rankings stay right after a product is renamed or unlisted.
- **Sheets values are strings:** every numeric field goes through `Number(...)` before summing, and the `--sheet` tests check this.
- **AI success rate** comes from `ai_traces.status`: `ok` is a normal reply (the LLM in Live, the rule-based model in Demo), `degraded` means the LLM failed and the rule-based model answered, `fallback` is a fixed apology. A rising `degraded` share usually means trouble with the API key, the model or the quota.

Number cards carry `data-admin-go`; clicking switches tabs:

```js
// js/ui-admin.js
stat(r.todo.toShip, '待出貨', 'orders:已付款')   // "To ship" → orders filtered to "paid"
function go(target) {
  var parts = target.split(':');
  if (parts[0] === 'orders') filter = { status: parts[1] || '', q: '' };
  tab = parts[0];
  render();
}
```

## Java Equivalent

```java
@RestController
@RequestMapping("/api/admin")
@PreAuthorize("hasRole('ADMIN')")
@RequiredArgsConstructor
public class DashboardController {
    private final DashboardService dashboard;

    @GetMapping("/dashboard")
    public DashboardDto get() { return dashboard.snapshot(); }
}

public record DailyStat(LocalDate date, long orders, BigDecimal revenue) {}

public interface OrderRepository extends JpaRepository<Order, String> {
    // Let the database GROUP BY; don't pull every order into the application
    @Query("""
        SELECT new com.example.shop.DailyStat(
                 CAST(o.createdAt AS LocalDate),
                 COUNT(o),
                 COALESCE(SUM(CASE WHEN o.status IN :paid THEN o.total END), 0))
        FROM Order o
        WHERE o.createdAt >= :from
        GROUP BY CAST(o.createdAt AS LocalDate)
        ORDER BY 1""")
    List<DailyStat> daily(@Param("from") LocalDateTime from, @Param("paid") Set<OrderStatus> paid);

    long countByStatus(OrderStatus status);
}

@Service
@RequiredArgsConstructor
public class DashboardService {
    private static final ZoneId TAIPEI = ZoneId.of("Asia/Taipei");
    private final OrderRepository orders;
    private final Clock clock;                       // inject a Clock so tests can pin "today"

    @Cacheable(value = "dashboard", sync = true)     // with Caffeine expireAfterWrite=30s
    public DashboardDto snapshot() {
        LocalDate today = LocalDate.now(clock.withZone(TAIPEI));
        var days = orders.daily(today.minusDays(6).atStartOfDay(), PAID_STATUSES);
        return new DashboardDto(
            fillMissingDays(days, today),             // days without orders become 0
            orders.countByStatus(OrderStatus.PENDING),
            orders.countByStatus(OrderStatus.PAID));
    }
}
```

With more data, a common approach is a scheduled job that writes daily reports, so the dashboard reads only the summary table:

```java
@Scheduled(cron = "0 5 0 * * *", zone = "Asia/Taipei")
public void rollupYesterday() { dailyReportRepository.upsert(computeFor(LocalDate.now(TAIPEI).minusDays(1))); }
```

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `adminDashboard` returns the whole page | `DashboardDto` / BFF endpoint | Fewer frontend round trips |
| `forEach` aggregation in code | JPQL / SQL `GROUP BY` | Let the database do it at scale |
| Computed live every time | Short-TTL `@Cacheable`, `@Scheduled` daily reports | Trade freshness for speed |
| `ctx.now()` injected via deps | Inject a `Clock` | Testable time |
| `+8h` for the Taipei date | `ZoneId.of("Asia/Taipei")` | "Today" is defined by the business's time zone |
| 7 empty buckets up front | Zero-fill (generate_series / in code) | Charts don't skip dates |
| `data-admin-go` jumps and filters | Frontend route with a query (`/orders?status=PAID`) | From a metric straight to the to-do list |

## Interview Points

- **Today in which time zone?** The server may run in UTC while the business is in Taiwan, 8 hours apart at the date boundary. This site stores `created_at` as a Taipei time string; Java uses `ZoneId` and an injected `Clock`.
- **Define metrics consistently:** which statuses count as revenue, whether cancelled orders count as sales: one definition across the site, or the overview and the orders page disagree.
- **Live calculation vs. pre-aggregation:** with little data, scanning the whole table each time is simplest. As data grows, consider indexes, SQL aggregation, short caching, scheduled daily reports or materialized views, in that order; measure the bottleneck first.
- **Dashboards should lead to action:** a number alone isn't enough; clicking it should take you where the work happens, like "To ship" opening a pre-filtered order list.
- **Access:** the dashboard includes revenue and customer data, so like other admin APIs it's registered as `admin`, and members get 403.
