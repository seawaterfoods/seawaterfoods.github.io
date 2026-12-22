---
title: 把抽抽樂從 Spring Boot 搬進瀏覽器
date: 2026-12-22 14:22:06
category: 專案紀錄
tags: [JavaScript,Spring Boot,測試]
---

這個網站放在 GitHub Pages，只能放 HTML、JS、CSS 這種靜態檔，沒有地方跑 Java。上一篇的 meal-draw 想讓人點開就玩，只能把它改寫成瀏覽器跑得動的 JavaScript。

這篇記搬的過程：Java 的類別各自搬到哪裡、原本連登入和問卷都要搬，後來只留下遊客抽選，還有審查時抓到的幾個 bug。

<!-- more -->

## 照海味鮮市的做法

同一個網站上的海味鮮市已經走過一次。它的後端是一份 ES5 寫的 `backend/core`，不呼叫任何瀏覽器或 GAS 的 API，資料存取、時間、計數器都從 `deps` 傳進來。同一份程式在瀏覽器裡配 localStorage 跑，在 Node 裡用 `node:vm` 載入跑測試。

抽抽樂整套照抄。畫面呼叫 `Api.call('guestDraw', {lat, lng})`，中間先做一次 JSON 序列化、等 100～250 毫秒假裝在走網路，再交給 `service.handle(req, meta)` 依 `action` 找處理函式。

## Java 的類別搬到哪裡

遊客抽選用到的 Java 類別不多：

| meal-draw（Java） | 部落格版 |
|---|---|
| `GuestController` | `backend/core/modules/guest.js` 的 `guestDraw` |
| `DrawEngine`（只搬遊客用的方法） | `backend/core/engine.js` 的 `MealEngine(random)` |
| `OpeningHours`、`Distance` | `backend/core/place.js` |
| `Random`、`Clock` 兩個 bean | `deps.random`、`deps.now` |
| `GuestRateLimiter`（`@Component`） | `deps.counter` |
| Spring Data JPA + H2 | `deps.repo`，Demo 存在 localStorage |

`DrawEngine` 在 Java 版就寫成純邏輯，類別註解是「不碰資料庫與 Spring，隨機來源由外部注入」，所以幾乎是一行一行翻。會員才用到的加權、預算、不吃的東西、近期不重複，這次都沒搬。

資料表只剩 `restaurants`、`menu_items`、`convenience_items` 三張，欄位只存純值。雖然現在只有 Demo，還是照海味鮮市的規矩寫，留著以後放上 GAS 的路。

## 亂數從外面傳進來

Java 的 `DrawEngine` 建構子收一個 `Random`，每次抽都是 `nextInt`：

```java
// src/main/java/tw/mealdraw/draw/DrawEngine.java
Place p = open.get(random.nextInt(open.size()));
```

JavaScript 沒有 `nextInt`，`engine.js` 自己包一個 `pick`：

```js
// projects/meal-draw/backend/core/engine.js
/** Java：list.get(random.nextInt(list.size())) */
function pick(list) {
  return list[Math.floor(random() * list.length)];
}
```

`random` 就是 `deps.random`。Demo 給 `Math.random`，測試給固定種子的 mulberry32。要說清楚的是，這樣只保證呼叫亂數的次數和順序跟 Java 一樣：餐廳是抽店一次、抽菜一次，超商是抽店一次再加主食、配菜、飲料各一次。兩邊的亂數產生器不同，就算都用種子 42，抽出來的結果也對不上。

次數有寫成測試，把 `random` 換成會記次數的函式（`tools/tests-meal/03-engine.test.mjs`）：

```js
const calls = [];
const counting = () => { calls.push(1); return 0.5; };
f.draw(undefined, f.engine(counting));
assert.equal(calls.length, 2, '餐廳：抽店一次、抽菜一次');
```

## 台北時間就加 8 小時

Java 版的 `Clock` bean 設成 `Asia/Taipei`，`OpeningHours` 判斷前先用 `withZoneSameInstant` 換成台北時間。ES5 沒有順手的時區 API，`place.js` 的做法很土：台灣沒有日光節約時間，毫秒直接加 8 小時，再用 `getUTCHours()` 這類方法讀，常數就是 `TZ_OFFSET_MS = 8 * 3600 * 1000`。

跨午夜照搬 `OpeningHours.openPeriod`：11:00-02:00 存成 11:00 到第 26 小時，凌晨 1 點再回頭看前一天那段。離關門不到 30 分鐘當作沒開，也一起搬。

## 頻率限制換成 deps.counter

Java 的 `GuestRateLimiter` 是一個 `@Component`，用 `HashMap` 記每個 IP 一分鐘內的次數。瀏覽器裡沒有 IP，使用者也只有一個，所以 `guest.js` 只留規則，計數交給 `deps.counter`：

```js
// projects/meal-draw/backend/core/modules/guest.js
function checkRate(meta) {
  var counter = ctx.deps.counter;
  if (!counter) return;
  var key = 'guest:' + (meta.clientKey || 'local');
  if (counter.get(key) >= RATE_LIMIT) throw ctx.error('RATE_LIMITED', '請求太頻繁，請稍後再試');
  counter.incr(key, RATE_WINDOW_SEC);
}
```

它跟 `GuestController` 一樣排在驗證前面，`{lat: 25}` 這種少給一個的請求也算一次。計數器的實作在 `js/demo-backend.js` 的 `createCounter(clock)`，測試沒有另外寫假的，是用 `node:vm` 載入同一個檔案，換上固定時鐘來測。

## 做到一半，登入整個拿掉

一開始的計畫大很多，登入、問卷、每日上限、歷史、管理頁都要搬。第一個 commit `ccf16fa` 就做好登入了，密碼雜湊和 JWT 借海味鮮市的 `crypto.js`、`jwt.js`，Java 版修過的登入時間差也照做。審查還抓到假雜湊是第一次用到才計算，載入後第一次查無帳號的登入要多跑一次 PBKDF2，那一次就看得出時間差，又補了 `cde57f6` 修掉。

問卷做到一半，我決定部落格版只做遊客。Demo 的資料只在自己的瀏覽器裡，做登入和會員資料意義不大，示範頁也應該打開就能抽，不用先挑帳號。

於是第四個 commit 是 `refactor(meal): 移除登入，只保留遊客模式`，改了 23 個檔案，刪掉 777 行。登入 10:51 commit，12:53 拆掉。問卷半成品沒有 commit，用 `git stash` 先收著。Java 版有、這裡沒做的功能，寫在說明 `java-only.md`，頁尾點得到。

## 示範時鐘

營業時間的規則要特定時間才看得到：凌晨 3 點只剩 24 小時超商，凌晨 1 點還抽得到營業到 02:00 的店。白天打開頁面，這些都看不到。

所以右上角加了 🕒 示範時鐘，把後端看到的「現在」撥到指定的台北時間。localStorage 的 `meal_clock_offset` 只存一個偏移的毫秒數：

```js
// projects/meal-draw/js/demo-backend.js
function now() { return new Date(Date.now() + clockOffset()); }
```

存偏移，撥過去之後時間還會繼續走。後端只呼叫 `ctx.now()`，不知道有這個東西。

麻煩在頻率限制用的也是同一個時鐘。12:00 抽了幾次再撥回 03:00，舊視窗的開始時間就落在「未來」，照原本的判斷會一直卡住。所以 `createCounter` 多一條：現在早於視窗開始，這個視窗就算過期。Java 的 `Clock` 不會倒退，不用管這個。

## 每個功能旁邊的「？」

跟海味鮮市一樣，每個功能旁都有「？」，點開讀 `explain/<主題>.md`，每個 `##` 是一個分頁，有流程圖、本站實作、Java 對照、概念對照、面試重點，目前 9 篇。Java 對照的片段一律從 meal-draw 原始碼複製並標路徑，改到功能就在同一個 commit 改說明。

有一次錯在說明本身。`java-only.md` 的流程圖照 Java 註解寫「連續跳過 3 次」，可是 `Preference` 只有在回答詢問時才 `resetSkip`，中間抽到別的類別不會歸零，實際上是累積 3 次。後來流程圖改成累積，也註明了註解的用詞。

## 審查抓到的 bug

這次的任務大多由一個 AI 子代理實作，另一個子代理審查，意見再補成一個修正 commit。寫這篇之前分支上有 16 個 commit，其中 6 個是審查後的修正。挑幾個畫面上碰得到的：

| 問題 | 修法 | commit |
|---|---|---|
| sessionStorage 裡「今天抽過的籤」被改壞時，畫籤紙會丟例外，後面解鎖的程式沒跑到，按鈕一直鎖著 | 解鎖移到 `.catch` 之後；讀回來的資料不是陣列或欄位不齊就丟掉 | `2d3a14b` |
| 點「🧭 用我的位置」後不理權限提示，`getCurrentPosition` 一直不回來 | 外面包一個 15 秒的計時器，逾時改成不給位置 | `2d3a14b` |
| 手機上說明視窗被一長串行內程式碼撐寬 | `.markdown` 加 `overflow-wrap: anywhere` | `c06a36e` |
| 為了讓橫向流程圖在手機上看得清楚而加寬，直式的圖也被加寬 | 只加寬寬高比大於 1.5，或縮放比例低於 0.5 的圖 | `c06a36e` |

第一個我自己大概不會去測，誰會手動改 sessionStorage？可是只要發生一次，籤筒就一直鎖著，畫面上也沒有任何錯誤訊息。

測試目前是 `node tools/test-meal.mjs` 45 個全過，從 Java 翻過來的案例，有些在名稱後面用括號標了原本的測試名，例如 `guest_21stRequestInWindow_429`。

## 接下來

還沒做的是整個分支的審查，之後再用 QA Bug Hunter 從頭掃一遍 `projects/meal-draw/`，找到的 bug 另外修、另外補測試。

想試的話直接打開[吃什麼抽抽樂](/projects/meal-draw/)，右上角「📘 實作說明」有每篇說明的總覽。Java 版的抽選規則和 QA 紀錄在上一篇〈[用 Spring Boot 做吃什麼抽抽樂](/blog/post/?p=meal-draw-spring-boot)〉。
