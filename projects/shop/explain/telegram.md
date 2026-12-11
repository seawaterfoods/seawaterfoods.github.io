# Telegram Bot

同一套客服也可以在 Telegram 上使用。Bot 收到的訊息由 GAS 處理，和網站客服共用對話紀錄、AI 回覆與真人接手。管理員在網站後台的回覆，預設不會轉發到 Telegram（開啟 `TELEGRAM_AGENT_REPLY` 才會）。

Telegram 只在 Live 模式（部署 GAS 後）可用，Demo 模式沒有伺服器可以接收 Webhook。

## 流程

```mermaid
sequenceDiagram
  participant U as Telegram 使用者
  participant TG as Telegram 伺服器
  participant G as GAS doPost
  participant C as chat 模組
  participant A as 網站後台
  U->>TG: 「運費多少」
  TG->>G: POST /exec?tg=密語 {update_id, message}
  G->>G: 檢查 tg 參數、update_id 去重
  G->>C: handle({action:"chat", visitorId:"tg_<chat id>"}, {trusted:true})
  C-->>G: AI 回覆
  G->>TG: sendMessage(chat_id, 回覆)
  TG-->>U: 回覆
  Note over U,A: 使用者輸入 /human 後
  A->>C: adminChatReply
  C->>TG: sendMessage「👩‍💼 客服：…」
```

## 本站實作

網站和 Telegram 共用同一個 `/exec` 網址，用 `update_id` 區分：

```js
// backend/gas/main.js
function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  if (body.update_id !== undefined) { handleTelegram(body, e.parameter.tg); return json({ ok: true }); }
  return json(getService().handle(body));            // 網站請求：不帶 meta
}
```

三個安全與可靠性處理：

```js
function handleTelegram(update, secret) {
  // 1. 驗證來源：Telegram 支援 secret_token header，但 GAS 讀不到 header，改用網址參數
  if (secret !== props.getProperty('TELEGRAM_WEBHOOK_SECRET')) return;

  // 2. 去重：GAS 回應是 302 轉址，Telegram 可能判定失敗而重送同一個 update
  if (cache.get('tg:' + update.update_id)) return;
  cache.put('tg:' + update.update_id, '1', 21600);

  // 3. 可信身分：tg_ 開頭的訪客代碼只有這裡能用（meta.trusted），網站前端無法冒用
  var res = getService().handle(
    { action: 'chat', visitorId: 'tg_' + chatId, message: text },
    { trusted: true, channel: 'telegram' });
  res.messages.forEach(function (m) { if (m.role === 'ai' || m.role === 'system') gasTelegramSend(chatId, m.content); });
}
```

設定 Webhook（`backend/gas/setup.js`）：

```js
UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/setWebhook', {
  method: 'post', contentType: 'application/json',
  payload: JSON.stringify({ url: WEB_APP_URL + '?tg=' + secret, allowed_updates: ['message'], drop_pending_updates: true })
});
```

轉真人時也可以通知值班人員：在 Script Properties 設定 `TELEGRAM_ADMIN_CHAT`，訪客輸入 `/human` 就會收到「🙋 某某要求真人客服」。

**客服回覆預設不轉發到 Telegram**：後台的客服回覆只有在 Script Property `TELEGRAM_AGENT_REPLY=true` 時才送回 Telegram。避免任何拿到後台的人用店家的 Bot 對真實使用者發訊息；Live 模式的示範管理員本來就是唯讀，不能回覆。

## Java 對照

```java
@RestController
@RequiredArgsConstructor
public class TelegramWebhookController {
    private final ChatService chat;
    private final TelegramClient telegram;          // RestClient 包裝 Bot API
    private final StringRedisTemplate redis;
    @Value("${telegram.webhook-secret}") String secret;

    @PostMapping("/telegram/webhook")
    public ResponseEntity<Void> onUpdate(
            @RequestHeader("X-Telegram-Bot-Api-Secret-Token") String token,   // Spring 讀得到 header
            @RequestBody Update update) {
        if (!MessageDigest.isEqual(token.getBytes(), secret.getBytes())) return ResponseEntity.status(401).build();

        // 去重：SET NX + 過期時間
        var first = redis.opsForValue().setIfAbsent("tg:" + update.updateId(), "1", Duration.ofHours(6));
        if (!Boolean.TRUE.equals(first)) return ResponseEntity.ok().build();

        var msg = update.message();
        var reply = chat.receive(Channel.TELEGRAM, "tg_" + msg.chat().id(), msg.text());
        reply.messages().forEach(m -> telegram.sendMessage(msg.chat().id(), m.content()));
        return ResponseEntity.ok().build();          // 盡快回 200，Telegram 才不會重送
    }
}
```

處理時間長時，可以先回 200，再把工作丟到 `@Async` 或訊息佇列處理。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| 網址參數 `?tg=` | `X-Telegram-Bot-Api-Secret-Token` header | 驗證請求來自 Telegram |
| CacheService 存 `update_id` | Redis `SET NX EX` | Webhook 冪等 |
| `meta.trusted` | 依端點決定身分來源 | 不信任 body 裡的身分 |
| `tg_<chat id>` 訪客代碼 | `Channel` + 外部 ID | 多通道共用對話 |
| `UrlFetchApp` 呼叫 Bot API | `RestClient` / TelegramBots 函式庫 | 送出訊息 |
| 同步處理後回應 | 先回 200 再非同步處理 | 避免逾時重送 |

## 面試重點

- **Webhook 的共同原則**：驗證來源（簽章或密語）、冪等（事件 ID 去重）、快速回應（重的工作非同步處理）。金流通知、GitHub Webhook、LINE Bot 都一樣。
- **為什麼用網址參數而不是 header？** GAS 的 `doPost(e)` 拿不到 HTTP header，這是平台限制。網址參數會出現在部分紀錄中，安全性比 header 差，正式環境應使用 header。
- **多通道客服**：網站、Telegram、LINE 共用同一個對話模型，只在入口轉換格式，回覆時依 channel 決定送回哪裡。這是 Adapter 模式的典型應用。
