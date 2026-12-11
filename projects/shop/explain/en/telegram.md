# Telegram bot

The same support agent works on Telegram. GAS handles the bot's messages, sharing conversation history, AI replies and human handoff with the website chat. Replies from the admin console are not forwarded to Telegram unless `TELEGRAM_AGENT_REPLY` is turned on.

Telegram works only in Live mode (after deploying GAS); Demo mode has no server to receive the webhook. The bot replies in English when the customer writes in English.

## Flow

```mermaid
sequenceDiagram
  participant U as Telegram user
  participant TG as Telegram servers
  participant G as GAS doPost
  participant C as chat module
  participant A as Admin console
  U->>TG: "How much is shipping?"
  TG->>G: POST /exec?tg=secret {update_id, message}
  G->>G: Check the tg parameter, dedupe update_id
  G->>C: handle({action:"chat", visitorId:"tg_<chat id>"}, {trusted:true})
  C-->>G: AI reply
  G->>TG: sendMessage(chat_id, reply)
  TG-->>U: reply
  Note over U,A: After the user types /human
  A->>C: adminChatReply
  C->>TG: sendMessage "👩‍💼 Agent: …"
```

## Implementation

The website and Telegram share one `/exec` URL, told apart by `update_id`:

```js
// backend/gas/main.js
function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  if (body.update_id !== undefined) { handleTelegram(body, e.parameter.tg); return json({ ok: true }); }
  return json(getService().handle(body));            // website request: no meta
}
```

Three safety and reliability measures:

```js
function handleTelegram(update, secret) {
  // 1. Verify the source: Telegram supports a secret_token header, but GAS can't read headers, so use a URL parameter
  if (secret !== props.getProperty('TELEGRAM_WEBHOOK_SECRET')) return;

  // 2. Dedupe: GAS responds with a 302 redirect, which Telegram may treat as a failure and resend
  if (cache.get('tg:' + update.update_id)) return;
  cache.put('tg:' + update.update_id, '1', 21600);

  // 3. Trusted identity: tg_ visitor IDs only work from here (meta.trusted); the website can't impersonate them
  var res = getService().handle(
    { action: 'chat', visitorId: 'tg_' + chatId, message: text },
    { trusted: true, channel: 'telegram' });
  res.messages.forEach(function (m) { if (m.role === 'ai' || m.role === 'system') gasTelegramSend(chatId, m.content); });
}
```

Setting the webhook (`backend/gas/setup.js`):

```js
UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/setWebhook', {
  method: 'post', contentType: 'application/json',
  payload: JSON.stringify({ url: WEB_APP_URL + '?tg=' + secret, allowed_updates: ['message'], drop_pending_updates: true })
});
```

Handoffs can notify whoever is on duty: set `TELEGRAM_ADMIN_CHAT` in Script Properties and a visitor typing `/human` sends "🙋 so-and-so wants a person".

**Agent replies don't go to Telegram by default**: replies from the admin console are sent back to Telegram only when the Script Property `TELEGRAM_AGENT_REPLY=true` is set. This stops anyone who reaches the admin console from messaging real users through the store's bot. The Live demo admin is read-only anyway and can't reply.

## Java Equivalent

```java
@RestController
@RequiredArgsConstructor
public class TelegramWebhookController {
    private final ChatService chat;
    private final TelegramClient telegram;          // RestClient wrapper around the Bot API
    private final StringRedisTemplate redis;
    @Value("${telegram.webhook-secret}") String secret;

    @PostMapping("/telegram/webhook")
    public ResponseEntity<Void> onUpdate(
            @RequestHeader("X-Telegram-Bot-Api-Secret-Token") String token,   // Spring can read headers
            @RequestBody Update update) {
        if (!MessageDigest.isEqual(token.getBytes(), secret.getBytes())) return ResponseEntity.status(401).build();

        // Dedupe: SET NX with an expiry
        var first = redis.opsForValue().setIfAbsent("tg:" + update.updateId(), "1", Duration.ofHours(6));
        if (!Boolean.TRUE.equals(first)) return ResponseEntity.ok().build();

        var msg = update.message();
        var reply = chat.receive(Channel.TELEGRAM, "tg_" + msg.chat().id(), msg.text());
        reply.messages().forEach(m -> telegram.sendMessage(msg.chat().id(), m.content()));
        return ResponseEntity.ok().build();          // return 200 quickly so Telegram doesn't resend
    }
}
```

For slow work, return 200 first and hand the job to `@Async` or a message queue.

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| URL parameter `?tg=` | `X-Telegram-Bot-Api-Secret-Token` header | Verify the request came from Telegram |
| `update_id` in CacheService | Redis `SET NX EX` | Idempotent webhooks |
| `meta.trusted` | Identity source decided by the endpoint | Don't trust identity in the body |
| `tg_<chat id>` visitor ID | `Channel` + external ID | One conversation model across channels |
| `UrlFetchApp` calls the Bot API | `RestClient` / TelegramBots library | Send messages |
| Respond after processing | Return 200, then process asynchronously | Avoid timeout resends |

## Interview Points

- **Common webhook principles:** verify the source (signature or shared secret), be idempotent (dedupe by event ID), respond fast (do heavy work asynchronously). Payment notifications, GitHub webhooks and LINE bots all work the same way.
- **Why a URL parameter instead of a header?** GAS's `doPost(e)` can't see HTTP headers; it's a platform limit. URL parameters show up in some logs, so they're weaker than headers; production should use the header.
- **Multi-channel support:** the website, Telegram and LINE share one conversation model, converting formats only at the edges and sending replies back by channel. A textbook use of the adapter pattern.
