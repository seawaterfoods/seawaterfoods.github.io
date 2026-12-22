# Java 版才有的功能

meal-draw（Spring Boot 版）有登入、問卷、每日上限、歷史、管理頁等會員功能。部落格版只做了遊客模式：打開頁面就能抽，範圍固定 1500 公尺，營業中的店平均抽一家。這篇列出 Java 版有、這裡沒做的功能，每一項附上 meal-draw 設計文件的章節名稱和沒做的理由。

這些功能都沒搬，因為部落格版的後端就在你的瀏覽器裡。帳號、密碼雜湊、簽章金鑰、AI 金鑰放進前端都等於公開，localStorage 的資料使用者自己就改得動。會員功能搬過來，保護不了什麼，還要多一道登入才能試。

## 流程

Java 版一次會員抽選經過的步驟。最下面「部落格版有做」那一框是遊客端點，和會員流程分開：

```mermaid
flowchart TB
  LOGIN["登入，拿到 JWT"] --> Q["填問卷<br/>AI 換算類別比重"]
  Q --> DRAW["POST /api/draws"]
  DRAW --> LIMIT{"今天抽滿 5 次？"}
  LIMIT -- "是" --> E429["429 DAILY_LIMIT"]
  LIMIT -- "否" --> SKIP["前一筆改成已跳過<br/>類別記一次跳過"]
  SKIP --> W["依比重、預算、不吃的東西<br/>加權抽店、抽菜"]
  W --> ASK["同一類別累積跳過 3 次<br/>附上詢問"]
  ASK --> CARD["結果卡"]
  CARD --> ACC["就吃這個"]
  ACC --> REP["回報實際點了什麼"]
  CARD --> HIS["最近 14 天紀錄"]
  subgraph BLOG["部落格版有做"]
    G["POST /api/guest/draws<br/>遊客平均抽、保底、頻率限制"]
  end
```

## 本站實作

部落格版沒有這些功能，對應的地方是這樣處理的：

| Java 版功能 | 設計文件章節 | 部落格版 | 沒做的理由 |
|---|---|---|---|
| JWT 登入、示範帳號 | 8.「API」、14.「實作細節」的〈帳號與 token〉 | 沒有登入，頁面上寫「免登入，每個人都是遊客」 | 帳號、BCrypt 雜湊、JWT 金鑰都會在前端，誰都看得到。多一道登入只會讓示範更難操作 |
| 問卷與 AI 換算比重 | 4.「問卷」、6.「AI 的角色」 | 沒有問卷，遊客不看偏好 | 問卷要存在帳號底下；AI 換算要 `NVIDIA_API_KEY`，金鑰不能放進網頁 |
| 依比重加權抽選、預算、不吃的東西、交通方式決定範圍 | 5.1「距離範圍」、5.2「兩階段抽選」 | 遊客規則：範圍固定 1500 公尺，平均抽店、平均抽菜 | 這些條件都來自問卷，沒有問卷就沒有輸入 |
| 每日上限 5 次 | 5.3「每日上限」 | 改用遊客頻率限制：每分鐘 20 次 | 上限依帳號計算；在瀏覽器裡清掉 localStorage 就歸零，擋不住誰 |
| 跳過與詢問 | 5.4「跳過與詢問」 | 沒有 | 要靠抽選紀錄算跳過次數，比重存在帳號的偏好裡 |
| 就吃這個 | 3.「使用者看到的流程」、14.〈抽選狀態與每日上限〉 | 籤紙只有「再抽一次」 | 按下去會把紀錄改成已選，用來排除 3 天內選過的店，也是回報的前提；遊客沒有紀錄 |
| 最近 14 天紀錄 | 8.「API」、14.〈抽選紀錄與店名〉 | 「今天抽過的籤」，存在這個分頁的 sessionStorage | 歷史存在伺服器的 `DrawRecord`；部落格版不存任何紀錄，只在頁面上暫存 |
| 依店名推測菜單、使用者回報菜價 | 15.「依店名推測菜單與使用者回報」 | 沒有；R016～R018 沒有菜單，永遠抽不到 | 推測要呼叫 AI；回報要兩位不同使用者價格相近才更新菜單，沒有帳號就分不出誰是誰 |
| 管理頁 | 16.「管理頁」 | 沒有；頁尾的「重置示範資料」把資料還原 | 管理頁要 ADMIN 角色；在 Demo 裡改菜單只有你自己看得到 |

部落格版保留了這些功能在結果卡上的痕跡：`DrawResponse` 的 `menuNote` 與 `curatedOn` 照 Java 版判斷推測的菜與回報的菜（`backend/core/modules/guest.js` 的 `storeResponse`），只是示範資料全是整理過的菜，畫面上看不到。Java 版回應裡給會員的 `question` 欄位（詢問）則沒有放。

## Java 對照

權限規則集中在 `SecurityConfig`。部落格版只搬了第一行 `permitAll()` 裡的 `/api/guest/**`，其他兩行就是 Java 版才有的會員與管理功能：

```java
// meal-draw：src/main/java/tw/mealdraw/config/SecurityConfig.java（節錄）
.authorizeHttpRequests(a -> a
        .requestMatchers("/", "/index.html", "/app.js", "/app.css", "/admin.html", "/admin.js",
                "/favicon.ico", "/error",
                "/api/auth/**", "/api/guest/**",
                "/swagger-ui/**", "/swagger-ui.html", "/v3/api-docs/**").permitAll()
        .requestMatchers("/api/admin/**").hasRole("ADMIN")
        .requestMatchers("/api/me/**", "/api/draws/**").hasAnyRole("USER", "ADMIN")
        .anyRequest().denyAll())
```

會員抽選、就吃這個、歷史三個端點都在 `DrawController`，身分從 JWT 解出來的 `CurrentUser` 拿，不從請求本文拿：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawController.java（節錄）
@PostMapping("/{id}/accept")
public Map<String, Object> accept(@AuthenticationPrincipal CurrentUser user, @PathVariable Long id) {
    service.accept(user.userId(), id);
    return Map.of("id", id, "status", DrawStatus.ACCEPTED);
}

@GetMapping("/history")
public List<HistoryItem> history(@AuthenticationPrincipal CurrentUser user) {
    return service.history(user.userId());
}
```

每日上限、3 天內選過的店不再抽、歷史天數都是 `DrawService` 的常數：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawService.java（節錄）
static final int DAILY_LIMIT = 5;
static final int ACCEPTED_STORE_EXCLUSION_DAYS = 3;
static final int HISTORY_DAYS = 14;
static final String STORE_UNAVAILABLE = "店家資訊已無法取得";
```

跳過與詢問的門檻：

```java
// meal-draw：src/main/java/tw/mealdraw/preference/QuestionService.java（節錄）
/** 抽選時順帶的兩種詢問：連續跳過後的不喜歡確認，以及調降很久之後的加回確認。 */
@Service
public class QuestionService {

    static final int DISLIKE_SKIP_THRESHOLD = 3;
    static final int ADD_BACK_DAYS = 14;
    static final double DISLIKE_FACTOR = 0.5;
    static final double MIN_ADJUST = 0.1;
```

註解寫「連續跳過」，實際算的是同一類別累積的跳過次數（設計文件 5.4：從上次詢問後算起）。次數存在 `Preference.skipCount`，中間按「就吃這個」不會歸零，要等使用者回答詢問，`QuestionService` 才呼叫 `resetSkip`。

使用者回報要兩個人說法相近才算數，這條規則沒有帳號就做不出來：

```java
// meal-draw：src/main/java/tw/mealdraw/menu/MenuReportService.java（節錄）
/**
 * 使用者回報實際點了什麼、多少錢。防亂填：
 * 只能回報自己按過「就吃這個」的餐廳結果、每筆一次；菜名與價格要通過 {@link DishNames}；
 * 一個人的回報不會改菜單，要兩位不同使用者回報同一道菜、價格差距在 30% 內，才用兩人的平均價更新。
 */
@Service
public class MenuReportService {

    /** 兩筆價格的高低比不超過這個值才算「相近」。 */
    static final double AGREEMENT_RATIO = 1.3;
```

## 概念對照

| meal-draw（Java） | 部落格版 | 說明 |
|---|---|---|
| `AuthController` + `JwtService` + `JwtAuthFilter` | 沒有 | 部落格版沒有身分，所有 action 都是 `public` |
| `PreferenceService` + `WeightAdvisor`（AI 或規則） | 沒有 | 問卷與比重 |
| `DrawEngine.drawStore`（加權） | `MealEngine.drawStoreUniform`（平均） | 部落格版只搬遊客用的方法 |
| `DrawService.DAILY_LIMIT` | `guest.js` 的 `RATE_LIMIT`（每分鐘 20 次） | 會員限每天，遊客限每分鐘 |
| `DrawRecord` + `GET /api/draws/history` | sessionStorage 的「今天抽過的籤」 | 紀錄存在伺服器，或只存在這個分頁 |
| `MenuGuessJob`（每 15 秒一批）+ `MenuReportService` | 沒有 | 菜單推測與回報 |
| `admin.html` + `/api/admin/**` | 頁尾「重置示範資料」 | 資料維護 |

## 面試重點

- **範圍怎麼切？** 先問 Demo 要讓人看到什麼。部落格版的讀者想知道「抽選規則在瀏覽器裡跑起來是什麼樣子」，遊客模式已經涵蓋兩階段抽選的骨架、營業時間、保底與頻率限制。會員功能要登入、要 AI 金鑰，放進瀏覽器保護不了什麼，就留在 Java 版。
- **拿掉的功能怎麼交代？** 說明裡照實寫 Java 版有哪些、為什麼這裡沒有，附設計文件的章節名稱。結果卡保留了 `menuNote`、`curatedOn` 兩個分支，那是 Java 版菜單推測與回報留下的痕跡，示範資料用不到，說明裡也照實寫「畫面上看不到」。
- **遊客模式少了每日上限，濫用怎麼辦？** Java 版的遊客本來就沒有每日上限（設計文件 5.5 節：遊客沒有每日上限，改用 IP 頻率限制），部落格版照搬同一條規則。
- **可追問**：「如果要把會員功能搬過來，最先遇到的問題是什麼？」密鑰。JWT 簽章金鑰和 AI 金鑰都必須留在伺服器上。同站的海味鮮市用 Google Apps Script 當後端，金鑰放在 Script Properties；抽抽樂的 core 也照同樣的規則寫（不呼叫平台 API、副作用都經 `deps`），要搬的話可以走同一條路，但這個分支沒有做。
