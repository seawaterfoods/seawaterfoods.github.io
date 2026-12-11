# 海味鮮市：部署到 Google Apps Script

不部署也能用：前端預設是 **Demo 模式**，後端程式直接在瀏覽器執行。以下步驟是要啟用 **Live 模式**（資料存在 Google Sheets、真的寄信、AI 客服接 NVIDIA 模型、Telegram Bot）。

## 權限說明

- 所有資源都建立在**你自己的 Google 帳號**底下：試算表由 `setup()` 用 `SpreadsheetApp.create()` 建立在你的雲端硬碟，不需要開放雲端硬碟給任何人。
- 授權範圍（`appsscript.json` 的 `oauthScopes`）只有四項：試算表、對外連線（NVIDIA / Telegram）、寄信、觸發器。沒有要求完整的 Google Drive 權限。
- Web App 以「我（部署者）」的身分執行、存取權為「所有人」，訪客不需要登入 Google，也碰不到你的其他檔案，只能透過 `doPost` 呼叫已定義的 API。
- API Key、JWT 金鑰都存在 Script Properties，不在程式碼與前端裡。

## 1. 準備 clasp

```bash
npm install -g @google/clasp
clasp login                       # 用瀏覽器登入你的 Google 帳號
```

到 <https://script.google.com/home/usersettings> 開啟「Google Apps Script API」。

## 2. 連結 Apps Script 專案

```bash
cd projects/shop/backend
cp .clasp.json.example .clasp.json   # 填入 scriptId（專案網址 /projects/ 後面那串）
clasp push                           # 會覆蓋該專案現有的程式碼
```

> ⚠️ `clasp push` 會用本資料夾的檔案**取代**專案裡所有程式碼。如果專案裡有要保留的東西，先 `clasp pull` 到別的資料夾備份，或另外建立新專案（`clasp create --type webapp --title 海味鮮市`）。

## 3. 初始化

在 Apps Script 編輯器選擇函式 `setup` → 執行 → 依提示授權。完成後執行紀錄會顯示試算表網址。

`setup()` 會：建立試算表、產生 `JWT_SECRET` 與 `TELEGRAM_WEBHOOK_SECRET`、寫入示範資料、安裝兩個觸發器（每日 04:00 自動重置、每小時取消逾時未付款的訂單）。重複執行是安全的。

> Live 模式的示範管理員是**唯讀**（`demo-admin`）：登入畫面公開了管理員帳密，所以 GAS 端一律降級，個資遮罩、不能寫入。要在線上完整管理，請設定 `OWNER_EMAIL`、`OWNER_PASSWORD`（見第 6 節）建立店主帳號。

## 4. 部署 Web App

編輯器右上角「部署」→「新增部署作業」→ 類型「網頁應用程式」：

- 執行身分：**我**
- 存取權：**所有人**

複製 `/exec` 網址：

1. 填到 `projects/shop/config.js` 的 `apiUrl`
2. 也填到 Script Properties 的 `WEB_APP_URL`（Telegram 用）

## 5. 更新程式

改完程式後要推上去，再把既有部署更新到新版本，網址才會換成新內容（網址不變）：

```bash
cd projects/shop/backend
clasp push --force                                  # 推送程式碼
clasp deployments                                   # 查詢部署 ID（/exec 網址中間那串；clasp 3 起為 list-deployments）
clasp deploy -i <部署 ID> -d "這次改了什麼"          # 更新既有部署，不會產生新網址
```

也可以在編輯器「管理部署作業」→ 編輯 → 版本選「新版本」。

> 這次更新新增了每小時的 `expirePendingOrders` 觸發器。從舊版升級時，推送後在編輯器執行一次 `installTriggers`（或再執行一次 `setup`）。

> ⚠️ 推送前先確認 `appsscript.json` 沒有被改回預設值。這個檔案要有 `webapp`（`executeAs: USER_DEPLOYING`、`access: ANYONE_ANONYMOUS`）、四項 `oauthScopes` 與 `timeZone: Asia/Taipei`；缺了 `webapp` 的話，部署後網址會顯示「找不到網頁」。

不要用 `clasp deploy` 不加 `-i`，那會建立新部署、產生新網址，`config.js` 的 `apiUrl` 和 Telegram Webhook 都得跟著改。

## 6. 選用功能（專案設定 → 指令碼屬性）

| 屬性 | 用途 |
|---|---|
| `NVIDIA_API_KEY` | 到 <https://build.nvidia.com/models> 選模型 → Get API Key。沒設定時客服用規則式回覆 |
| `NVIDIA_MODEL` | 主模型，預設 `nvidia/nemotron-3.5-lightning-30b-a3b`。必須支援工具呼叫（function calling） |
| `NVIDIA_FALLBACK_MODEL` | 備援模型，預設 `mistralai/mistral-large-4-1t-a52b`，主模型失敗時使用 |
| `MAIL_ENABLED` | 設為 `true` 才會真的寄信（個人帳號每日約 100 封上限） |
| `TELEGRAM_BOT_TOKEN` | 向 @BotFather 建立 Bot 取得 |
| `TELEGRAM_ADMIN_CHAT` | 轉真人時通知誰（你自己的 chat id） |
| `TELEGRAM_AGENT_REPLY` | 設為 `true` 才把後台客服回覆轉發到 Telegram（預設關閉；Live 的示範管理員是唯讀，本來就不能回覆） |
| `OWNER_EMAIL`、`OWNER_PASSWORD` | 店主帳號：Live 模式唯一有完整管理權限的帳號（示範管理員都是唯讀）。兩個都設才啟用，帳號不必是 Email 格式（例如 `admin`）。⚠️ 帳密太簡單會被猜中，等於公開完整管理權限與客人個資；改密碼直接改屬性，每日重置不影響 |
| `ORDER_RATE_MAX` | 全站每 10 分鐘最多幾張新訂單，預設 30 |
| `ORDER_EXPIRE_HOURS` | 未付款訂單幾小時後自動取消並回補庫存，預設 2 |

設定後可以執行：

- `testLlm`：實打一次 LLM（含工具定義），確認金鑰、模型可用，以及模型會不會呼叫工具。預設模型取自 [linyork/customer-service](https://github.com/linyork/customer-service) 在 2026/11/22 的實測，NVIDIA 的模型目錄會變動，回 404 就換一個模型
- `setTelegramWebhook`：設定 Telegram Webhook（需要 `TELEGRAM_BOT_TOKEN` 與 `WEB_APP_URL`），並把 Bot username 填到 `config.js` 的 `telegramBot`
- `showStatus`：檢查目前設定

## 7. 本機測試

推送前先跑測試，指令見根目錄 [README.md](../../README.md#測試)。

## 檔案對照

```
backend/
├─ appsscript.json        GAS 設定：時區、V8、授權範圍、Web App
├─ core/                  與瀏覽器 Demo 模式共用的後端核心
└─ gas/
   ├─ main.js             doGet / doPost、Telegram Webhook
   ├─ integrations.js     鎖、計數器、LLM、MailApp、Telegram、getService()
   ├─ sheet-repo.js       Google Sheets Repository
   └─ setup.js            setup、dailyReset、expirePendingOrders、installTriggers、setTelegramWebhook、testLlm、showStatus
```
