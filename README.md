# SeaWaterFoods

吳健均（Joe Wu）的作品集與學習日誌，網址為 https://seawaterfoods.github.io/

整個網站都是**純 HTML + JavaScript，沒有建置流程**。push 到 GitHub 就會上線，本機用任何靜態伺服器打開就能預覽。

## 開發文件在哪裡

| 文件 | 內容 | 給誰看 |
|---|---|---|
| `README.md`（本檔） | 目錄結構、本機預覽、新增日誌、海味鮮市與抽抽樂概要、測試、Pages 設定 | 開發者 |
| [`projects/shop/DEPLOY.md`](projects/shop/DEPLOY.md) | 海味鮮市部署到 Google Apps Script（Live 模式）、Script Properties | 開發者 |
| `CLAUDE.md` | 架構規則與注意事項（core 不可呼叫平台 API、字串值、i18n 規則等） | AI 協作工具 |
| `projects/shop/explain/*.md` | 每個功能的實作說明，網站上的「？」按鈕；英文版在 `explain/en/` | 網站訪客 |
| `projects/meal-draw/explain/*.md` | 抽抽樂每個功能的實作說明（只有中文） | 網站訪客 |
| `blog/posts/ai-development.md` | 學習日誌裡的〈AI 應用開發〉 | 網站訪客 |
| `blog/posts/build-seawaterfoods.md` | 重建過程的日誌 | 網站訪客 |
| `blog/posts/meal-draw-spring-boot.md` | 日誌〈用 Spring Boot 做吃什麼抽抽樂〉（Java 版） | 網站訪客 |
| `blog/posts/meal-draw-browser.md` | 日誌〈把抽抽樂從 Spring Boot 搬進瀏覽器〉（部落格版） | 網站訪客 |

## 目錄結構

```
/
├─ index.html                 首頁：自我介紹、作品、技能、經歷
├─ 404.html                   找不到頁面＋舊版 Hexo 網址轉址
├─ assets/                    共用 CSS / JS（header、深色模式、Markdown 渲染）
├─ ai/                        舊網址，導向學習日誌的〈AI 應用開發〉
├─ blog/
│   ├─ index.html             日誌列表（搜尋、標籤篩選）
│   ├─ post/index.html        日誌閱讀頁（/blog/post/?p=檔名）
│   ├─ posts/*.md             日誌原稿（沿用 Hexo front-matter 格式）
│   ├─ img/                   日誌圖片
│   └─ posts.json             日誌索引（工具產生）
├─ projects/
│   ├─ shop/                  海味鮮市：電商示範（前端＋GAS 後端＋實作說明，見下方）
│   ├─ meal-draw/             吃什麼抽抽樂：Spring Boot 專案的遊客抽選移植（見下方）
│   ├─ java-practice/         設計模式與 LeetCode 練習原始碼瀏覽
│   └─ 2048/                  2048 遊戲（Vite 打包產物）
├─ tools/                     索引產生、新增日誌、測試與 i18n 檢查（Node 18+，不需安裝套件）
│   ├─ test-shop.mjs、tests/  海味鮮市測試
│   └─ test-meal.mjs、tests-meal/  抽抽樂測試
└─ .github/workflows/         push 後自動更新索引
```

## 本機預覽

`fetch()` 無法在 `file://` 下讀取檔案，所以需要一個靜態伺服器，擇一即可：

- **VS Code**：安裝 Live Server 擴充，在 `index.html` 按右鍵「Open with Live Server」
- **Node**：`npx serve .`，打開 http://localhost:3000
- **Python**：`python -m http.server 8000`，打開 http://localhost:8000

> 網站使用 `/` 開頭的絕對路徑，請從 repo 根目錄啟動伺服器。日誌閱讀頁放在 `blog/post/index.html`（網址 `/blog/post/?p=檔名`），這樣各種靜態伺服器都不會吃掉查詢參數。

## 新增日誌

### 方法一：指令（推薦）

```bash
node tools/new-post.mjs Spring-Security-1 "Spring Security 入門(一)" "Spring,Java" Spring
```

會建立 `blog/posts/Spring-Security-1.md` 並更新 `blog/posts.json`。編輯內容後 commit、push 即可。

### 方法二：手動或直接在 GitHub 網頁新增

在 `blog/posts/` 新增 `.md` 檔，開頭加上 front-matter：

```markdown
---
title: 文章標題
date: 2026-12-05 10:00:00
category: 分類
tags: [Java,Spring]
index_img: img/封面.png
---

摘要，會顯示在列表上。

<!-- more -->

正文……
```

push 之後 GitHub Actions 會自動重新產生 `posts.json`。本機預覽時要看到列表更新，請執行 `node tools/build-index.mjs`。

### 撰寫說明

- 圖片放在 `blog/img/`，以 `![](img/xxx.png)` 引用
- 支援 GitHub 風格 Markdown、程式碼高亮，以及 ` ```mermaid ` 流程圖
- `<!-- more -->` 之前的文字是列表摘要

## 海味鮮市（projects/shop）

可以實際操作的海鮮電商示範，網址 `/projects/shop/`。每個功能旁的「？」會打開實作說明：流程圖、本站程式碼、Java 21 + Spring Boot 3 對照與面試重點。

| 功能 | 說明文件 |
|---|---|
| 架構、跨網域呼叫 GAS、Demo 模式、多國語系 | `explain/architecture.md`、`transport.md`、`demo-mode.md`、`i18n.md` |
| 商品、購物車、下單防超賣與冪等、訂單狀態機、模擬金流、查訂單 | `products.md`、`cart.md`、`checkout.md`、`order-state.md`、`payment.md`、`order-lookup.md` |
| JWT、密碼雜湊與登入防護、RBAC | `jwt.md`、`password.md`、`rbac.md` |
| AI 客服（ReAct 工具迴圈）、AI 追蹤、真人接手、Telegram Bot | `ai-chat.md`、`ai-trace.md`、`human-handoff.md`、`telegram.md` |
| 總覽儀表板、後台、Email outbox、重置示範資料 | `dashboard.md`、`admin.md`、`email.md`、`reset.md` |

共 21 篇，英文版在 `explain/en/`，介面切到 EN 時優先讀取。網址加 `?help=<主題>` 可直接打開某一篇，例如 `/projects/shop/?help=ai-chat`。

### 目錄

```
projects/shop/
├─ index.html             頁面；依相依順序載入 backend/core 與前端 js
├─ config.js              公開設定：apiUrl（填了就是 Live 模式）、telegramBot
├─ backend/
│   ├─ core/              共用後端核心：crypto、jwt、schema、seed、service、modules/*.js
│   └─ gas/               GAS 部署層（見 DEPLOY.md）
├─ js/                    前端：api.js、demo-backend.js、ui-*.js、help.js、i18n*.js
├─ css/shop.css
└─ explain/               實作說明（中文）＋ en/（英文）
```

### 兩種模式

- **Demo 模式**（預設）：後端核心 `backend/core/` 直接在瀏覽器執行，資料存在 localStorage，不需要任何部署。
- **Live 模式**：同一份核心部署到 Google Apps Script，資料存在 Google Sheets。部署步驟見 [projects/shop/DEPLOY.md](projects/shop/DEPLOY.md)。

### 多國語系

右上角 EN／中文 切換，範圍是海味鮮市介面、實作說明與 AI 客服（作品集不做英文）。

- 介面文字用 `T('中文原文')` 包起來，靜態 HTML 用 `data-i18n` 標記；英文字典在 `js/i18n-en.js`，查不到就顯示中文
- 示範商品與 FAQ 的英文在 `backend/core/seed.js` 的 `ShopSeed.en`
- AI 客服依每則訊息的語言回覆
- 新增介面文字或說明文件後，執行 `node tools/check-i18n.mjs` 檢查漏翻

### 開發時要注意

- `backend/core/` 不可呼叫瀏覽器、GAS 或 Node 的 API，副作用一律從 `deps` 注入
- Google Sheets 讀回來的值都是字串，比較與加總前先 `Number()` / `String()`
- 新增 module 檔案要在 `index.html` 加 `<script>`；改了資料表或示範資料要調高 `js/demo-backend.js` 的 `DB_VERSION`
- 新功能要在 `js/help.js` 的 `TOPICS` 登記，並新增 `explain/<主題>.md` 與英文版
- AI 客服的工具、上限或模型有變動時，一併更新 `explain/ai-chat.md` 與 `blog/posts/ai-development.md`

### 現場 Demo 建議順序

1. 商店頁上方提示列「📘 看實作說明總覽」，說明架構與兩種模式
2. 加入購物車 → 結帳（選信用卡）→ 結果頁展開「再送一次」示範冪等
3. 用測試卡號 `4000 0000 0000 0002` 付款失敗，再用 `4242 4242 4242 4242` 付款成功
4. 右上角「登入」→「👤 示範會員」一鍵登入，再點名字看 JWT 內容
5. 右下角客服：問「干貝還有貨嗎」、輸入 `/human`；到後台「💬 客服」點 AI 訊息的「🔍 追蹤」看工具呼叫過程
6. 改用「管理員」登入 → 後台「📊 總覽」看今日數字與待辦，再推進訂單狀態、看寄信紀錄、回覆客服、系統頁「併發下單測試」（這些寫入操作請在 Demo 模式示範：Live 模式的示範管理員是唯讀，個資遮罩）
7. 右上角「🛠 API」看每一次請求與回應
8. 右上角切到 EN，用英文問客服「How much is shipping?」
9. 結束前到後台「系統」重置示範資料

AI 客服的設計（ReAct 工具迴圈、身分注入、模型重試與備援、AI 追蹤）參考 [linyork/customer-service](https://github.com/linyork/customer-service)。

### 測試

```bash
node tools/test-shop.mjs           # 後端核心（記憶體 Repository）
node tools/test-shop.mjs --sheet   # 後端核心 + GAS 的 Sheets Repository（模擬試算表）
node tools/test-gas.mjs            # GAS 部署層冒煙測試
node tools/check-i18n.mjs          # 檢查介面文字與說明文件有沒有漏翻
```

沒有篩選參數；`test-shop.mjs` 會載入 `tools/tests/*.mjs` 全部檔案。

## 吃什麼抽抽樂（projects/meal-draw）

每天不知道吃什麼，就搖一支籤。網址 `/projects/meal-draw/`。

原版是另一個 Spring Boot 專案 meal-draw（Java 25、Spring Boot 4.2、H2），有登入、偏好問卷、加權抽選、每日上限與管理頁。這裡**只移植遊客模式**：

- 1500 公尺內營業中的店平均抽一家；餐廳再從菜單平均抽一道菜，超商從主食、配菜、飲料三格各抽一個品類
- 沒給位置或附近沒有營業中的店，給保底結果（超商組合或一個類別），籤紙上的提示會說明原因
- 遊客頻率限制：一分鐘 20 次，超過回 429
- 抽選結果不存，「今天抽過的籤」只放在分頁的 sessionStorage
- 右上角 🕒 示範時鐘可以把後端時間撥到別的時候，用來試營業時間與跨午夜

店家與菜單都是虛構的示範資料。只做繁中，沒有 Live 模式。Java 版才有的會員功能在說明 `java-only.md` 裡列出，並說明部落格版為什麼沒做。

### 和海味鮮市共用的架構

照海味鮮市的模式：一份不依賴平台的後端核心 `backend/core/`，在瀏覽器（Demo）與測試（`node:vm`）裡跑同一份程式。所有 API 走 `service.handle(req, meta)`，依 `action` 分派；資料、時間、亂數、計數器都由 `deps` 注入。core 維持 ES5 與全域變數的寫法，資料表欄位都是純值，之後要部署到 GAS 也不必改寫。

和海味鮮市不同的地方：沒有登入，路由只有 `public` 一種；也不載入海味鮮市的 crypto、jwt。

### 目錄

```
projects/meal-draw/
├─ index.html             頁面；依相依順序載入 backend/core 與前端 js
├─ backend/core/          enums、seed（虛構店家與菜單）、place（營業時間、距離）、schema、
│                         engine（抽選引擎）、service、modules/（catalog、guest、info）
├─ js/                    前端：api.js、demo-backend.js、ui-*.js、help.js、main.js
├─ css/meal.css           夜市籤筒風格
└─ explain/               實作說明
```

說明主題：`architecture`、`demo-mode`、`help`、`guest`、`draw-engine`、`fallback`、`demo-clock`、`security`、`java-only`。每篇的 Java 程式片段取自 meal-draw 原始碼並標明檔案路徑。網址加 `?help=<主題>` 打開某一篇，`?guide=1` 打開總覽。

### 開發時要注意

- 規則和海味鮮市相同：core 不呼叫平台 API、讀回的值先轉型、新增 module 要在 `index.html` 加 `<script>`、改了資料表或示範資料要調高 `js/demo-backend.js` 的 `DB_VERSION`
- 時間一律經 `ctx.now()`、亂數經 `ctx.random()`，測試才能注入固定時鐘與固定種子
- 改到某個功能時，一併更新它的 `explain/<主題>.md`；新功能要在 `js/help.js` 的 `TOPICS` 登記

### 現場 Demo 建議順序

1. 右上角「📘 實作說明」打開總覽，先看〈整體架構〉
2. 位置選「📍 示範廣場」，按「搖一支籤」幾次，餐廳和超商組合都會出現
3. 改選「🚫 不給位置」再抽，看保底結果與提示
4. 右上角「🕒 示範時鐘」選「凌晨 3:00」，回到「📍 示範廣場」再抽，只剩 24 小時超商；看完再打開 🕒 按「回到現在」
5. 右上角「🛠 API」看每一次請求與回應
6. 用「📍 示範廣場」連續抽，從這一分鐘的第一次抽籤算起，第 21 次會看到 429
7. 頁尾「Java 版才有的功能」看部落格版沒做的部分

### 測試

```bash
node tools/test-meal.mjs           # 後端核心（記憶體 Repository、固定時鐘、固定種子亂數）
```

會載入 `tools/tests-meal/*.mjs` 全部檔案，沒有篩選參數。也用 `node:vm` 載入前端的 `js/demo-backend.js` 與 `js/api.js`，換上假的 localStorage，測 Demo 後端與 `Api.call` 遇到儲存空間被封鎖、空間滿了或資料被改壞時的處理。

## GitHub Pages 設定

Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `master`、資料夾選 `/ (root)`。
根目錄的 `.nojekyll` 讓 GitHub 不經過 Jekyll 處理，檔案原樣發布。

## 2048 重新打包

2048 的原始碼不在這個 repo。重新打包時請把 Vite 的 `base` 設為 `/projects/2048/`，再把 `dist/` 內容覆蓋到 `projects/2048/`。
