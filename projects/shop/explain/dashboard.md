# 總覽儀表板：即時彙總

管理員進入後台會先看到「📊 總覽」。這一頁把今日營運、待處理事項、近 7 日趨勢、熱銷商品、低庫存，以及 AI 客服的回覆品質放在同一頁。點「待付款」「待出貨」「等待真人客服」這類數字，會直接跳到對應的分頁，訂單分頁還會自動套用狀態篩選。

設計參考 [linyork/customer-service](https://github.com/linyork/customer-service) 後台的「總覽」分頁。

## 流程

```mermaid
sequenceDiagram
  participant A as 管理員
  participant UI as 總覽分頁
  participant D as adminDashboard
  participant R as Repository
  A->>UI: 開啟後台
  UI->>D: {token}
  D->>D: 路由檢查 role = admin
  D->>R: list orders / order_items / products / users
  D->>R: list chat_sessions / ai_traces
  D->>D: 以台北時間分日彙總、排序熱銷、計算 AI 成功率
  D-->>UI: {today, todo, days, topProducts, chat, ai, ...}
  A->>UI: 點「待出貨 3」
  UI->>UI: 切到訂單分頁，filter.status = 已付款
```

## 本站實作

一支 API 回傳整頁需要的資料，前端只負責排版（`backend/core/modules/admin.js`）：

```js
ctx.route('adminDashboard', 'admin', function () {
  var today = ctx.nowText().slice(0, 10);                 // 台北時間 YYYY-MM-DD
  var base = ctx.now().getTime() + 8 * 3600 * 1000;
  for (var i = 6; i >= 0; i--) {                          // 先建好 7 天的空桶，沒訂單的日子也會顯示 0
    var d = new Date(base - i * 86400000).toISOString().slice(0, 10);
    byDay[d] = { date: d, orders: 0, revenue: 0 };
  }
  orders.forEach(function (o) {
    var d = String(o.created_at).slice(0, 10);            // created_at 是字串，前 10 碼就是日期
    if (byDay[d]) { byDay[d].orders++; if (PAID[o.status]) byDay[d].revenue += Number(o.total); }
    if (o.status === S.PENDING) todo.toPay++;
    if (o.status === S.PAID) todo.toShip++;
  });
  ...
});
```

幾個細節：

- **營收只算已付款、已出貨、已完成**：待付款和已取消不算收入，和「📦 訂單」分頁的統計口徑相同。
- **熱銷排除已取消的訂單**：用 `order_items` 的快照品名與金額彙總，商品改名或下架後排行仍然正確。
- **Sheets 的值都是字串**：所有數字欄位都先 `Number(...)` 再加總，`--sheet` 測試會驗證這點。
- **AI 成功率**來自 `ai_traces.status`：`ok` 是正常回覆（Live 是 LLM，Demo 是規則式模型）、`degraded` 是 LLM 失敗後降級成規則式、`fallback` 是固定道歉。`degraded` 比例升高，通常代表 API Key、模型或額度出了問題。

前端的數字卡片帶 `data-admin-go`，點了就切分頁：

```js
// js/ui-admin.js
stat(r.todo.toShip, '待出貨', 'orders:已付款')
function go(target) {
  var parts = target.split(':');
  if (parts[0] === 'orders') filter = { status: parts[1] || '', q: '' };
  tab = parts[0];
  render();
}
```

## Java 對照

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
    // 由資料庫做 GROUP BY，不要把所有訂單撈回應用程式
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
    private final Clock clock;                       // 注入 Clock，測試時可以固定「今天」

    @Cacheable(value = "dashboard", sync = true)     // 搭配 Caffeine expireAfterWrite=30s
    public DashboardDto snapshot() {
        LocalDate today = LocalDate.now(clock.withZone(TAIPEI));
        var days = orders.daily(today.minusDays(6).atStartOfDay(), PAID_STATUSES);
        return new DashboardDto(
            fillMissingDays(days, today),             // 沒訂單的日子補 0
            orders.countByStatus(OrderStatus.PENDING),
            orders.countByStatus(OrderStatus.PAID));
    }
}
```

資料量再大一點時，常見做法是排程寫入日報表，儀表板只讀彙總表：

```java
@Scheduled(cron = "0 5 0 * * *", zone = "Asia/Taipei")
public void rollupYesterday() { dailyReportRepository.upsert(computeFor(LocalDate.now(TAIPEI).minusDays(1))); }
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `adminDashboard` 一次回傳整頁 | `DashboardDto` / BFF 端點 | 減少前端多次往返 |
| 程式內 `forEach` 彙總 | JPQL / SQL `GROUP BY` | 量大時交給資料庫 |
| 每次即時計算 | `@Cacheable` 短 TTL、`@Scheduled` 日報表 | 用新鮮度換效能 |
| `ctx.now()` 由 deps 注入 | 注入 `Clock` | 時間可測試 |
| `+8h` 換算台北日期 | `ZoneId.of("Asia/Taipei")` | 「今天」要以營運時區定義 |
| 預先建 7 天空桶 | 補零（generate_series / 程式補） | 圖表不會缺日期 |
| `data-admin-go` 跳轉並篩選 | 前端路由帶 query（`/orders?status=PAID`） | 從指標直接到待辦清單 |

## 面試重點

- **「今天」是哪個時區的今天？** 伺服器可能在 UTC，營運在台灣，日期邊界差 8 小時。本站統一用台北時間字串存 `created_at`，Java 則用 `ZoneId` 和注入的 `Clock`。
- **統計口徑要一致**：「營收」算哪些狀態、取消單算不算熱銷，要在全站同一個定義，否則總覽和訂單頁的數字會對不上。
- **即時計算 vs. 預先彙總**：本站資料少，每次掃全表最簡單。資料量變大時，依序考慮加索引、SQL 彙總、短時間快取、排程寫入日報表或物化檢視，先量測瓶頸再決定。
- **儀表板要能「行動」**：數字本身不夠，點下去要能到達處理的地方，例如「待出貨」直接打開已篩選好的訂單清單。
- **權限**：儀表板含營收與顧客資料，和其他後台 API 一樣以 `admin` 註冊，會員呼叫會得到 403。
