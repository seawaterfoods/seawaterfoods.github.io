# Resetting demo data on a schedule

This site is open for anyone to use, so the data gets messy fast (products unlisted, stock bought out). There are two ways to reset it:

- **Manually:** Admin → "⚙️ System" → "Reset demo data" (admin only, at most once every 30 seconds)
- **Automatically:** in Live mode, a GAS time trigger resets everything at 4 a.m. every day

Demo mode data lives in your own browser and doesn't affect anyone else; you can also pick "Clear local Demo data" from the mode badge at the top.

## Flow

```mermaid
flowchart TB
  subgraph Manual
    A["Admin presses reset"] --> B{"Within the 30-second cooldown?"}
    B -- yes --> C["429 try again later"]
    B -- no --> D["Acquire the lock"]
  end
  subgraph Automatic
    T["GAS time trigger<br/>daily 04:00"] --> D
  end
  D --> E["Each module's seeder builds initial data<br/>catalog: products / auth: sample accounts (passwords re-hashed)"]
  E --> F["repo.reset(): clear every table and write"]
  F --> G["Release the lock"]
```

## Implementation

Each module owns its own initial data:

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

A reset collects every seeder's output and writes it in one go:

```js
// service.js
function seed() {
  var data = {};
  Object.keys(ShopSchema).forEach(function (t) { data[t] = []; });   // tables without a seeder → emptied
  seeders.forEach(function (fn) { fn(data); });
  deps.repo.reset(data);
}

// modules/admin.js
ctx.route('resetDemo', 'admin', function () {
  if (!ctx.deps.cooldown('resetDemo', 30)) throw ctx.error('TOO_MANY_REQUESTS', 'You can reset only once every 30 seconds');
  ctx.withLock(function () { ctx.seed(); });
});
```

The GAS schedule (`backend/gas/setup.js`):

```js
function installDailyReset() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'dailyReset'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });        // don't install twice
  ScriptApp.newTrigger('dailyReset').timeBased().atHour(4).everyDays(1)
    .inTimezone('Asia/Taipei').create();
}

function dailyReset() { getService().seed(); }
```

## Java Equivalent

```java
@Component
@RequiredArgsConstructor
public class DemoDataResetJob {
    private final List<DemoSeeder> seeders;      // each module implements DemoSeeder; Spring collects them

    @Scheduled(cron = "0 0 4 * * *", zone = "Asia/Taipei")
    @SchedulerLock(name = "demoReset", lockAtMostFor = "PT10M")   // ShedLock: runs once across servers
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

Rate-limit the manual trigger:

```java
@PostMapping("/api/admin/demo/reset")
@PreAuthorize("hasRole('ADMIN')")
@RateLimiter(name = "demoReset")              // resilience4j: once per 30 seconds
public void resetNow() { demoDataResetJob.reset(); }
```

Another option for test data is building it with Flyway / Liquibase migrations at startup, or starting a clean database with Testcontainers in tests.

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `ctx.onSeed(fn)` | Injected `List<DemoSeeder>` | Each module manages its own data |
| `repo.reset(data)` | `deleteAllInBatch` + `saveAll` | Clear and rebuild |
| GAS time trigger | `@Scheduled(cron = ...)` | Scheduling |
| Script lock | ShedLock / Quartz cluster | Don't run a job twice |
| `cooldown('resetDemo', 30)` | `@RateLimiter` / Bucket4j | Prevent abuse |
| Sample passwords re-hashed | `PasswordEncoder.encode()` | No plain text even in seed data |

## Interview Points

- **Scheduling across several servers:** Spring's `@Scheduled` runs on every instance, so three servers run the job three times. Use ShedLock, Quartz in cluster mode, or an external scheduler (a Kubernetes CronJob). GAS has a single project, so it doesn't have this problem.
- **Why lock during a reset?** If someone places an order mid-reset, half the write could be wiped, or old data could be written back after the wipe.
- **Public demo environments invite abuse:** anyone can log in as admin with one click, so rate-limit, reset on a schedule, and keep the demo fully isolated from any real data.
