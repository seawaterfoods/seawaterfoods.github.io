---
title: 用 Spring Boot 做吃什麼抽抽樂
date: 2026-12-22 14:11:54
category: 專案紀錄
tags: [Spring Boot,Java,AI]
---

我每天都不知道要吃什麼。剛好手上有一份後端面試的作業要做，就拿這件事當題目：按一下，直接告訴我去哪家店、點哪道菜、大概多少錢，或是去超商買哪幾樣，例如飯糰、沙拉、無糖茶。照單點就好，不用想。

專案叫 meal-draw，用 Java 25 和 Spring Boot 4.2.0 寫。從 12/18 建 repo 到 12/20 加完管理頁，`git log` 一共 34 個 commit，README 最後記的測試結果是 209 個測試全過。下面記一下抽選規則怎麼定，還有 QA 抓到的幾個 bug。

<!-- more -->

## 為什麼用 Spring Boot

動手前我在設計文件裡列了三種做法：Spring Boot 後端配一個簡單網頁、Next.js 全端、純前端把資料存在瀏覽器。純前端最快，可是這是後端的作業，做成純前端就沒有後端可以看，管理員和權限也做不了。最後選 Spring Boot，抽選規則全部放在後端，才能寫測試、才能擋越權。

| 項目 | 用了什麼 |
|---|---|
| 框架 | Spring Boot 4.2.0、Java 25 |
| 資料庫 | H2 記憶體資料庫，每次啟動都是全新資料 |
| 登入 | Spring Security + JWT，token 有效 2 小時 |
| API 文件 | springdoc（Swagger UI） |
| 測試 | JUnit + MockMvc |

店家全部是虛構的，像「麵條研究所」「轉角便當」，超商門市叫「超商甲 示範門市」。沒有接 Google 地圖，店家來源是一個 `PlaceSource` 介面，這次只實作從設定檔讀資料的 `FakePlaceSource`。

## 抽選分兩階段

第一階段先抽店。候選店要在範圍內、現在有營業，而且我們有它的菜單。範圍看問卷填的交通方式：

| 交通方式 | 範圍 |
|---|---|
| 步行 | 800 公尺 |
| 腳踏車 | 2,000 公尺 |
| 機車 | 3,000 公尺 |
| 開車 | 5,000 公尺 |
| 沒填 | 1,500 公尺 |

營業時間每天一段，可以跨過午夜，例如 11:00～02:00。離關門不到 30 分鐘就當作沒開。另外會排除 3 天內按過「就吃這個」的店，以及今天已經抽出來過的結果，所以按「再抽一次」不會又看到同一個。

剩下的店，比重就是它那個類別的偏好比重，加權隨機抽一家。

第二階段抽菜。餐廳從菜單裡拿掉有「不吃」標籤和超過預算的菜，再依食量加權：份量跟使用者填的一樣 ×1.5，差一級 ×1.0，差兩級 ×0.5。超商比較麻煩，主食、配菜、飲料三格各抽一個品類，三個價格上限加起來不能超過預算。隨機試 20 次，都超過就改拿每格上限最低的那個，再超過就當這家門市沒有能用的組合。

兩個階段用的是同一個加權抽選，在 `draw/DrawEngine.java`：

```java
/** 依權重抽一個；權重 ≤ 0 的不會被抽到，全部 ≤ 0 回傳空。 */
private <T> Optional<T> weightedPick(List<T> items, ToDoubleFunction<T> weightFn) {
    double total = 0;
    for (T t : items) {
        total += Math.max(0, weightFn.applyAsDouble(t));
    }
    if (total <= 0) {
        return Optional.empty();
    }
    double r = random.nextDouble() * total;
    T last = null;
    for (T t : items) {
        double w = Math.max(0, weightFn.applyAsDouble(t));
        if (w <= 0) {
            continue;
        }
        last = t;
        r -= w;
        if (r < 0) {
            return Optional.of(t);
        }
    }
    return Optional.ofNullable(last);
}
```

`random` 是從建構子傳進來的，測試給固定種子，跑幾次結果都一樣。時間也是注入的 `Clock`，營業時間和「今天」的界線（用 Asia/Taipei 算）才測得到。

## 問卷和比重

問卷每一題都可以跳過，而且只有選項，沒有自己打字的欄位：

| 題目 | 選項 |
|---|---|
| 口味 | 清淡、重口味、愛吃辣、偏甜 |
| 喜歡的類型 | 麵食、飯類、便當、日式、韓式、西式、速食、早午餐、輕食、火鍋 |
| 不吃的東西 | 牛肉、豬肉、海鮮、辣、蛋奶、全素 |
| 預算 | 每餐 100、150、200、300 元 |
| 食量 | 小、中、大 |
| 交通方式 | 步行、腳踏車、機車、開車 |
| 超商也可以 | 是、否 |

年齡、性別、身高體重、疾病都不問。抽選用不到，收了只是多一份個資。

類別固定 11 個，從 `NOODLE` 到 `CONVENIENCE`。每個類別存兩個數字，一個是問卷換算出來的基礎比重，一個是調整係數，實際比重是兩個相乘。

調整係數跟「跳過」有關。抽完沒按「就吃這個」又抽一次，前一筆會改成 `SKIPPED`，那個類別記一次跳過。同一類累積 3 次，下一次抽選會多問一句「最近一直跳過 X，是不是不喜歡？」，回答不喜歡，係數乘 0.5，最低到 0.1。降過的類別 14 天沒被抽到，會再問要不要加回來。比重只放在後端，API 不回傳數值。

一般使用者每天最多抽 5 次，第 6 次回 429 `DAILY_LIMIT`，訊息是「今天抽太多次了，從剛剛的結果選一個吧」。

## AI 只負責換算比重

送出問卷時，後端把「口味」和「喜歡的類型」兩題的選項送給 NVIDIA build.nvidia.com 的免費模型，請它回每個類別的比重。只送這兩題，不帶帳號，也不帶其他欄位。抽選本身完全不呼叫 AI。

免費模型會逾時，回的格式也不一定對，所以回來的東西要先過 `preference/PreferenceService.java` 的 `validated`：

```java
/** 只接受非超商類別、值在 0.1 到 3.0；缺的補 1.0。不合格回 null。 */
static Map<Category, Double> validated(Map<Category, Double> suggested) {
    if (suggested == null) {
        return null;
    }
    Map<Category, Double> out = new EnumMap<>(Category.class);
    for (Map.Entry<Category, Double> e : suggested.entrySet()) {
        Double v = e.getValue();
        if (e.getKey() == null || e.getKey() == Category.CONVENIENCE || v == null || v.isNaN()
                || v < MIN_WEIGHT || v > MAX_WEIGHT) {
            return null;
        }
        out.put(e.getKey(), v);
    }
    for (Category c : Category.values()) {
        if (c != Category.CONVENIENCE) {
            out.putIfAbsent(c, 1.0);
        }
    }
    return out;
}
```

有一個值不合格就整包不用。沒設 `NVIDIA_API_KEY`、主模型加備援模型合計超過 5 秒、檢查沒過，都改走 `RuleWeightAdvisor`：喜歡的類別 1.5，其他 1.0。問卷照樣存成功。測試一律用假的實作，不會真的打出去。

後來 AI 多了第二個用途。沒有菜單的店會記進待補菜單，背景每 15 秒處理一批，依店名推測類別和最多 5 道菜，結果卡會標「AI 推測，請向店家確認」。店名放進提示詞時用 JSON 字串包起來，並註明店名只是資料、不是指令。AI 失敗就改用關鍵字規則，例如店名有「麵」就給乾麵、餛飩湯麵；規則也猜不出來，就留給管理者。

## 沒有位置的時候

一開始的設計是沒有定位就只抽一個類別。12/19 改成保底結果（`kind=FALLBACK`）：給一組不綁門市的超商組合，加上一個非超商的類別讓人自己挑，再附一句 `tip` 說明原因。

| 情況 | 回應 |
|---|---|
| 沒給位置 | 200 保底，tip「沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店」 |
| 附近沒有營業中的店 | 200 保底，tip「附近目前沒有營業中的店，先給你超商組合或一個類別」 |
| 附近有店，但全被條件濾掉 | 422 `NO_CANDIDATE`，請使用者放寬條件，不算進每日次數 |

遊客不用登入，不看問卷，範圍固定 1,500 公尺，營業中的店平均抽，也不存任何紀錄。遊客沒有每日上限，改成同一個 IP 每分鐘 20 次，第 21 次回 429 `RATE_LIMITED`。計數放在 `GuestRateLimiter` 的記憶體裡，IP 只拿來當計數的鍵，不寫進紀錄。

## 資安上的取捨

### 不存店名和座標

如果之後接 Google Places，依它的條款只有 `place_id` 可以長期保存。所以抽選紀錄 `DrawRecord` 只存店的外部編號 `storeRef`，加上我們自己的菜名、價格、類別。看歷史紀錄時才回頭向來源查店名，查不到就顯示「店家資訊已無法取得」。使用者的座標只在那次請求裡用，也不存。

### 問卷只給選項

送給 AI 的內容全部來自固定的選項，送出前再對一次白名單。使用者沒有欄位可以打字，也就塞不進指令或個資。

### 紀錄與權限

每個 `/api` 請求在終端機印一行，只有方法、路徑、狀態碼、錯誤代碼、帳號和耗時，不記 IP、token、請求內容與座標：

```
WARN ... api : POST /api/draws -> 422 NO_CANDIDATE user=user1 (72 ms)
```

查資料一律用 token 裡的身分。拿別人的抽選編號呼叫 `/api/draws/{id}/accept` 會回 404，不透露那一筆存在；一般帳號打 `/api/admin/**` 是 403。

## QA 抓到的 bug

功能做完後，12/19 用 Claude Code 的 QA Bug Hunter 外掛掃了一次整個專案。它分成抽選核心、存取層、偏好加 AI 加網頁三區去掃，每個疑點都要寫出會失敗的重現程式才算確認，過程中不改程式，只出報告。結果是確認 9 項、疑似 2 項，沒有嚴重等級的。

中等的有三項：

| 問題 | 修正 |
|---|---|
| 路徑參數錯誤、405、415、未知路徑的錯誤回應沒有 `code`，還把輸入原樣吐回來 | `ProblemHandlers` 覆寫 `handleExceptionInternal`，補上代碼和固定說明 |
| 網頁問卷「喜歡的類型」有「超商」，勾了整份問卷存不進去 | 選項拿掉超商 |
| 接受一筆 3 天前抽的結果，那家店沒被「3 天內不重複」排除 | `DrawRecord` 加 `acceptedAt`，改從按下的時間算 |

第三項是因為排除查詢比的是抽出來的時間，舊的那筆一按下去，就已經在 3 天外了。

### 登入的時間差

輕微的項目裡，跟資安有關的登入時間差也一起修了。QA 的計時腳本發現，帳號不存在時登入大約 4 毫秒就回 401，帳號存在但密碼錯大約 65 毫秒。兩種都是 401，訊息也一樣，可是看快慢就猜得出這個帳號有沒有人用。

原因是帳號不存在時直接跳過了 BCrypt 比對。修法是先準備一個固定的假雜湊，帳號找不到也拿它比一次（commit `3ea222c`，`auth/AuthController.java`）：

```java
@PostMapping("/login")
public LoginResponse login(@Valid @RequestBody LoginRequest req) {
    AppUser found = users.findByUsername(req.username()).orElse(null);
    String hash = found != null ? found.getPasswordHash() : dummyHash;
    boolean ok = encoder.matches(req.password(), hash);
    if (found == null || !ok) {
        throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "Wrong username or password");
    }
    AppUser user = found;
    return new LoginResponse(jwt.issue(user), user.getRole());
}
```

`dummyHash` 在建構子裡用 `encoder.encode("not-a-real-password")` 產生。另外補了 `LoginTimingTest` 兩個測試，修完重跑計時腳本，存在的帳號 0.066 秒，不存在的 0.065 秒。

### 同一個人同時抽

設計文件原本寫著「MVP 不處理同時送出的競爭情況」。後來為了估主機規格做壓測，限制 1 個 CPU 核心、Java 記憶體 512 MB、20 個連線同時打，1,000 次抽選裡有 9 次回 500。

拆開來是兩個問題。一個是兩個人同時第一次把同一家店記進待補菜單，撞到唯一限制。另一個是同一個人同時送好幾次抽選，跳過次數互相覆蓋，每日上限也可能多算，5 次的限制就擋不住了。

修法是抽選一開始先鎖住這個帳號那一列（commit `0616ca9`，`auth/AppUserRepository.java`）：

```java
/** 鎖住這個帳號那一列到交易結束，讓同一個人的抽選依序處理。 */
@Lock(LockModeType.PESSIMISTIC_WRITE)
@Query("select u from AppUser u where u.id = :id")
Optional<AppUser> lockById(@Param("id") Long id);
```

`DrawService.draw` 在 `request.validate()` 之後馬上呼叫 `users.lockById(userId)`，同一個人的抽選就會一個一個來。撞到唯一限制的那種，改成在 `DrawController` 整筆重試，最多 3 次，重試時那筆資料已經存在，就改成更新。

對應的測試是 `DrawConcurrencyTest.simultaneousDrawsBySameUser_respectDailyLimit` 和 `simultaneousFirstDraws_neverReturn500`。修完重跑壓測，1,000 次造訪沒有 500，每秒大約 12.8 次，跟修之前差不多。

### 推測菜單那兩輪

加上依店名推測菜單和使用者回報之後，針對那次改動（commit `99ab6ba`）又跑了一輪 QA，確認 5 項、疑似 1 項；修完再跑第二輪，又確認 3 項。挑幾個：

- 「大便當」被當成不雅字擋掉，加了例外。第二輪 QA 發現這個例外讓「大大便當」也過得去，再補一條「前面是『大』就不放行」。
- 關鍵字規則把「麵包坊」猜成麵店、「鍋貼」猜成火鍋、「飯店」猜成飯類。
- 價格填 99.5 會被截成 99 收下。Jackson 預設會把小數轉成整數，關掉之後回 400。
- 「肉鬆」沒被標成豬肉，不吃豬肉的人可能抽到推測出來的「肉鬆麵包」。

每一項都有對應的測試，例如 `DishNamesTest.largeBentoExemption_cannotHideBlockedWord`、`RuleMenuGuesserTest.bakeryPotstickerAndHotel_notMisread`。還沒修的也列在 README，像是管理 API 可以把超商門市登記成餐廳、網頁連點「就吃這個」會多跳一次錯誤，都是輕微等級。

## 部落格版

Java 版要先裝 JDK 25 才跑得起來，不方便直接給人點。所以我把它的遊客抽選搬進這個網站，做成[吃什麼抽抽樂](/projects/meal-draw/)，後端在瀏覽器裡跑，打開就能抽。

部落格版只有遊客模式：選位置、從營業中的店平均抽、每分鐘 20 次的限制、沒位置時的保底，另外多了一個示範時鐘，可以切到凌晨 3 點看營業時間的效果。登入、問卷、每日上限、跳過與詢問、推測菜單和管理頁都沒有搬，Demo 整個跑在瀏覽器裡，資料也只存在自己的瀏覽器，少了登入，打開就能操作。每個功能旁的「？」可以看流程圖和 Java 版的原始碼對照，頁尾的「Java 版才有的功能」列出沒搬的部分。

怎麼把 Spring Boot 的程式搬進瀏覽器，下一篇再寫。
