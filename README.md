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

## GitHub Pages 設定

Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `master`、資料夾選 `/ (root)`。
根目錄的 `.nojekyll` 讓 GitHub 不經過 Jekyll 處理，檔案原樣發布。

## 2048 重新打包

2048 的原始碼不在這個 repo。重新打包時請把 Vite 的 `base` 設為 `/projects/2048/`，再把 `dist/` 內容覆蓋到 `projects/2048/`。
