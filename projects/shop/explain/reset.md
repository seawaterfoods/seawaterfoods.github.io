# 重置示範資料與排程

這個網站會公開給很多人操作，資料很快就會被改亂（商品被下架、庫存被買光）。所以提供兩種重置方式：

- **手動**：後台「⚙️ 系統」→「重置示範資料」（需要管理員，30 秒內只能一次）
- **自動**：Live 模式每天凌晨 4 點由 GAS 時間觸發器自動重置

Demo 模式的資料存在你自己的瀏覽器，不會影響別人；也可以在右上角模式標籤選「清除本機 Demo 資料」。

## 流程

```mermaid
flowchart TB
  subgraph 手動
    A["管理員按下重置"] --> B{"30 秒冷卻中？"}
    B -- 是 --> C["429 請稍後再試"]
    B -- 否 --> D["取得鎖"]
  end
  subgraph 自動
    T["GAS 時間觸發器<br/>每天 04:00"] --> D
  end
  D --> E["每個模組的 seeder 產生初始資料<br/>catalog：商品 / auth：示範帳號（重新雜湊密碼）"]
  E --> F["repo.reset()：清空所有表並寫入"]
  F --> G["釋放鎖"]
```

## 本站實作

每個模組自己負責自己的初始資料：

```js
// modules/catalog.js
ctx.onSeed(function (data) {
  data.products = ShopSeed.products.map(function (p) { ...p, active: true });
});

// modules/auth.js
ctx.onSeed(function (data) {
  data.users = ShopSeed.accounts.map(function (a) {
    var salt = ctx.randomHex(32);
    return { ..., pass_salt: salt, pass_hash: hashPassword(a.password, salt) };
  });
});
```

重置時收集所有 seeder 的結果，一次寫入：

```js
// service.js
function seed() {
  var data = {};
  Object.keys(ShopSchema).forEach(function (t) { data[t] = []; });   // 沒有 seeder 的表 → 清空
  seeders.forEach(function (fn) { fn(data); });
  deps.repo.reset(data);
}

// modules/admin.js
ctx.route('resetDemo', 'admin', function () {
  if (!ctx.deps.cooldown('resetDemo', 30)) throw ctx.error('TOO_MANY_REQUESTS', '30 秒內只能重置一次');
  ctx.withLock(function () { ctx.seed(); });
});
```

GAS 排程（`backend/gas/setup.js`）：

```js
function installDailyReset() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'dailyReset'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });        // 避免重複安裝
  ScriptApp.newTrigger('dailyReset').timeBased().atHour(4).everyDays(1)
    .inTimezone('Asia/Taipei').create();
}

function dailyReset() { getService().seed(); }
```

## Java 對照

```java
@Component
@RequiredArgsConstructor
public class DemoDataResetJob {
    private final List<DemoSeeder> seeders;      // 每個模組實作 DemoSeeder，Spring 自動收集

    @Scheduled(cron = "0 0 4 * * *", zone = "Asia/Taipei")
    @SchedulerLock(name = "demoReset", lockAtMostFor = "PT10M")   // ShedLock：多台機器只跑一次
    @Transactional
    public void reset() {
        seeders.forEach(DemoSeeder::clear);
        seeders.forEach(DemoSeeder::seed);
    }
}

public interface DemoSeeder {
    void clear();
    void seed();
}

@Component
@RequiredArgsConstructor
class ProductSeeder implements DemoSeeder {
    private final ProductRepository repo;
    public void clear() { repo.deleteAllInBatch(); }
    public void seed() { repo.saveAll(DemoProducts.ALL); }
}
```

手動觸發加上限流：

```java
@PostMapping("/api/admin/demo/reset")
@PreAuthorize("hasRole('ADMIN')")
@RateLimiter(name = "demoReset")              // resilience4j：30 秒 1 次
public void resetNow() { demoDataResetJob.reset(); }
```

測試資料的另一種做法是每次啟動都用 Flyway / Liquibase 的 migration 建好，或在測試中用 Testcontainers 拉一個乾淨的資料庫。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `ctx.onSeed(fn)` | `List<DemoSeeder>` 自動注入 | 各模組管自己的資料 |
| `repo.reset(data)` | `deleteAllInBatch` + `saveAll` | 清空重建 |
| GAS 時間觸發器 | `@Scheduled(cron = ...)` | 排程 |
| Script Lock | ShedLock / Quartz Cluster | 排程不重複執行 |
| `cooldown('resetDemo', 30)` | `@RateLimiter` / Bucket4j | 防止被濫用 |
| 示範密碼重新雜湊 | `PasswordEncoder.encode()` | seed 也不存明文 |

## 面試重點

- **排程在多台機器上的問題**：Spring 的 `@Scheduled` 在每個實例上都會執行，部署三台就跑三次。要用 ShedLock、Quartz 叢集模式，或交給外部排程器（Kubernetes CronJob）。GAS 只有一個專案，所以沒有這個問題。
- **為什麼重置要加鎖？** 重置的同時如果有人在下單，可能寫入一半被清掉，或清掉後又被寫回舊資料。
- **公開的 Demo 環境要考慮濫用**：任何人都能一鍵登入管理員，所以要限流、定時重置，並確保 Demo 環境和任何真實資料完全隔離。
