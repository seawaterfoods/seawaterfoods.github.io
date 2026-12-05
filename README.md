# SeaWaterFoods

吳健均（Joe Wu）的作品集與學習日誌，網址為 https://seawaterfoods.github.io/

整個網站都是**純 HTML + JavaScript，沒有建置流程**。push 到 GitHub 就會上線，本機用任何靜態伺服器打開就能預覽。

## 目錄結構

```
/
├─ index.html                 首頁：自我介紹、作品、技能、經歷
├─ 404.html                   找不到頁面＋舊版 Hexo 網址轉址
├─ assets/                    共用 CSS / JS（header、深色模式、Markdown 渲染）
├─ blog/
│   ├─ index.html             日誌列表（搜尋、標籤篩選）
│   ├─ post/index.html        日誌閱讀頁（/blog/post/?p=檔名）
│   ├─ posts/*.md             日誌原稿（沿用 Hexo front-matter 格式）
│   ├─ img/                   日誌圖片
│   └─ posts.json             日誌索引（工具產生）
├─ projects/
│   ├─ shop/                  海味鮮市：電商示範（前端＋GAS 後端＋實作說明）
│   ├─ java-practice/         設計模式與 LeetCode 練習原始碼瀏覽
│   └─ 2048/                  2048 遊戲（Vite 打包產物）
├─ tools/                     索引產生、新增日誌腳本（Node 18+，不需安裝套件）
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
| 架構、跨網域呼叫 GAS、Demo 模式 | `explain/architecture.md`、`transport.md`、`demo-mode.md` |
| 商品、購物車、下單防超賣與冪等、訂單狀態機、模擬金流、查訂單 | `products.md`、`cart.md`、`checkout.md`、`order-state.md`、`payment.md`、`order-lookup.md` |
| JWT、密碼雜湊與登入防護、RBAC | `jwt.md`、`password.md`、`rbac.md` |
| AI 客服（ReAct 工具迴圈）、AI 追蹤、真人接手、Telegram Bot | `ai-chat.md`、`ai-trace.md`、`human-handoff.md`、`telegram.md` |
| 後台、Email outbox、重置示範資料 | `admin.md`、`email.md`、`reset.md` |

### 兩種模式

- **Demo 模式**（預設）：後端核心 `backend/core/` 直接在瀏覽器執行，資料存在 localStorage，不需要任何部署。
- **Live 模式**：同一份核心部署到 Google Apps Script，資料存在 Google Sheets。部署步驟見 [projects/shop/DEPLOY.md](projects/shop/DEPLOY.md)。

### 現場 Demo 建議順序

1. 商店頁上方黃色提示列「看實作說明總覽」，說明架構與兩種模式
2. 加入購物車 → 結帳（選信用卡）→ 結果頁展開「再送一次」示範冪等
3. 用測試卡號 `4000 0000 0000 0002` 付款失敗，再用 `4242 4242 4242 4242` 付款成功
4. 右上角「登入」→「👤 示範會員」一鍵登入，再點名字看 JWT 內容
5. 右下角客服：問「干貝還有貨嗎」、輸入 `/human`；到後台「💬 客服」點 AI 訊息的「🔍 追蹤」看工具呼叫過程
6. 改用「管理員」登入 → 後台：推進訂單狀態、看寄信紀錄、回覆客服、系統頁「併發下單測試」
7. 右上角「🛠 API」看每一次請求與回應
8. 結束前到後台「系統」重置示範資料

AI 客服的設計（ReAct 工具迴圈、身分注入、模型重試與備援、AI 追蹤）參考 [linyork/customer-service](https://github.com/linyork/customer-service)。

### 測試

```bash
node tools/test-shop.mjs           # 後端核心（記憶體 Repository）
node tools/test-shop.mjs --sheet   # 後端核心 + GAS 的 Sheets Repository（模擬試算表）
node tools/test-gas.mjs            # GAS 部署層冒煙測試
```

## GitHub Pages 設定

Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `master`、資料夾選 `/ (root)`。
根目錄的 `.nojekyll` 讓 GitHub 不經過 Jekyll 處理，檔案原樣發布。

## 2048 重新打包

2048 的原始碼不在這個 repo。重新打包時請把 Vite 的 `base` 設為 `/projects/2048/`，再把 `dist/` 內容覆蓋到 `projects/2048/`。
