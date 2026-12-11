# 真人接手

AI 回答不了的問題（指定到貨日、退換貨個案）要能轉給真人。訪客輸入 `/human`，或 AI 判斷需要真人（客訴、退換貨、指定到貨日）時呼叫 `request_human` 工具，就會轉接；管理員在後台「💬 客服」看到未讀數、回覆訊息，處理完按「交回 AI」。

示範資料裡已經有一段等待真人回覆的對話，用管理員登入後台就能看到。

## 流程

```mermaid
stateDiagram-v2
  [*] --> AI: 第一則訊息
  AI --> 真人: 訪客 /human
  AI --> 真人: AI 呼叫 request_human 工具
  AI --> 真人: 管理員直接回覆（接手）
  真人 --> AI: 訪客 /ai
  真人 --> AI: 管理員按「交回 AI」
  note right of 真人: AI 不再自動回覆<br/>訪客訊息累計未讀數
```

```mermaid
sequenceDiagram
  participant V as 訪客瀏覽器
  participant S as chat 模組
  participant T as Telegram（管理員）
  participant A as 後台
  V->>S: chat "/human"
  S->>S: mode = human，unread + 1
  S->>T: 🙋 某某要求真人客服（有設定時）
  S-->>V: 系統訊息「已為您轉接」
  loop 每 4 秒
    V->>S: chatHistory {after: 最後一則 id}
    S-->>V: 新訊息（通常是空的）
  end
  A->>S: adminChatSessions（每 5 秒）
  A->>S: adminChatMessages → unread = 0
  A->>S: adminChatReply "可以的"
  V->>S: chatHistory
  S-->>V: [客服人員：可以的]
  A->>S: adminChatRelease
  S->>S: mode = ai
```

## 本站實作

模式存在 `chat_sessions.mode`，每則訊息有 `role`：`user`、`ai`、`agent`（客服人員）、`system`。

```js
// backend/core/modules/chat.js：/human 指令與 request_human 工具共用
ctx.chatHandoff = function (visitorId, reason) {
  touch(visitorId, { mode: 'human', unread: Number(s.unread || 0) + 1 });
  ctx.publish('chat:handoff', { visitorId: visitorId, name: s.name, reason: reason });
  notifyAgent('🙋 客人要求真人客服
客人：' + s.name + '
原因：' + reason);   // 以【店家通知】開頭送到 Telegram
};

if (s.mode === 'human') {                                   // 真人模式：AI 不回，只記錄
  touch(visitorId, { unread: Number(s.unread || 0) + 1 });
  notifyAgent('💬 ' + s.name + '：' + text);
  return { mode: 'human', messages: [訪客訊息] };
}
```

真人客服的回覆會進入之後的 AI 對話歷史，以 assistant 身分加註「（真人客服）」，交回 AI 後模型知道前面真人答應過什麼：

```js
.map(function (m) {
  return { role: m.role === 'user' ? 'user' : 'assistant', content: m.role === 'agent' ? '（真人客服）' + m.content : m.content };
});
```

管理員回覆即接手：

```js
ctx.route('adminChatReply', 'admin', function (req, user) {
  touch(visitorId, { mode: 'human', unread: 0 });
  addMessage(visitorId, 'agent', user.name, text);
  if (s.channel === 'telegram') ctx.deps.telegramSend(chatId, '👩‍💼 客服：' + text);  // 從哪來就回哪去
});
```

**為什麼用輪詢？** GAS Web App 只能處理一般的 HTTP 請求，不支援 WebSocket 或 Server-Sent Events。所以前端在真人模式時每 4 秒用 `chatHistory {after: lastId}` 拿新訊息，只回傳增量。

**訪客身分**：訪客代碼由瀏覽器用 `crypto.getRandomValues()` 產生 96 位元隨機值，存在 localStorage，等同這段對話的通行碼。`tg_` 開頭的代碼保留給 Telegram，只有伺服器端（`meta.trusted`）可以使用，避免有人冒用 Telegram 使用者的對話。

**Telegram 客人的回覆**：管理員回覆預設只寫進對話紀錄，不轉發到 Telegram（`TELEGRAM_AGENT_REPLY=true` 才轉發）。Live 模式的示範管理員是唯讀，不能接手對話。

## Java 對照

正式系統通常用 WebSocket（STOMP）即時推播：

```java
@Configuration
@EnableWebSocketMessageBroker
public class WsConfig implements WebSocketMessageBrokerConfigurer {
    public void registerStompEndpoints(StompEndpointRegistry r) { r.addEndpoint("/ws"); }
    public void configureMessageBroker(MessageBrokerRegistry r) {
        r.enableSimpleBroker("/topic", "/queue");          // 多台機器改用 RabbitMQ / Redis relay
        r.setApplicationDestinationPrefixes("/app");
    }
}

@Controller
@RequiredArgsConstructor
public class ChatWsController {
    private final ChatService chat;
    private final SimpMessagingTemplate ws;

    @MessageMapping("/chat/{visitorId}")
    public void onVisitor(@DestinationVariable String visitorId, ChatIn msg) {
        var out = chat.receive(visitorId, msg.text());
        ws.convertAndSend("/topic/chat/" + visitorId, out.messages());   // 推給訪客
        if (out.handoff()) ws.convertAndSend("/topic/agents", out.session()); // 推給客服後台
    }

    @MessageMapping("/agent/{visitorId}")
    @PreAuthorize("hasRole('ADMIN')")
    public void onAgent(@DestinationVariable String visitorId, ChatIn msg, Principal agent) {
        var m = chat.agentReply(visitorId, agent.getName(), msg.text());
        ws.convertAndSend("/topic/chat/" + visitorId, List.of(m));
    }
}
```

只需要伺服器單向推播時，SSE 更簡單：

```java
@GetMapping(path = "/api/chat/{visitorId}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
public SseEmitter stream(@PathVariable String visitorId) {
    return chatEvents.subscribe(visitorId);    // 有新訊息時 emitter.send(...)
}
```

模式用 enum 管理：

```java
public enum ChatMode { AI, HUMAN }

@Transactional
public Reply receive(String visitorId, String text) {
    var s = sessions.findById(visitorId).orElseGet(() -> sessions.save(ChatSession.open(visitorId)));
    s.addUserMessage(text);
    if (isHandoff(text)) { s.handoff(); events.publishEvent(new HandoffRequested(s.getId())); return Reply.system("已轉接"); }
    if (s.getMode() == ChatMode.HUMAN) { s.incrementUnread(); return Reply.none(); }
    return aiReply(s, text);
}
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| 前端每 4 秒 `chatHistory` | WebSocket（STOMP）/ SSE | GAS 限制只能輪詢 |
| `after: lastId` 增量 | 訊息序號 / 游標 | 只拿新資料 |
| `chat_sessions.mode` | `ChatMode` enum | 對話狀態 |
| `unread` 計數 | 同左 / Redis 計數 | 後台提醒 |
| `ctx.publish('chat:handoff')` | `ApplicationEvent` / MQ | 通知值班人員 |
| Telegram 通知 | Slack / LINE Notify / PagerDuty | 值班告警 |
| `meta.trusted` 保留 `tg_` | 依通道驗證身分 | 不信任前端宣稱的身分 |
| 後台 5 秒刷新 | 訂閱 `/topic/agents` | 客服端即時更新 |

## 面試重點

- **輪詢、長輪詢、SSE、WebSocket 怎麼選？** 輪詢最簡單但浪費請求；長輪詢減少空回應；SSE 適合伺服器單向推播，走一般 HTTP；WebSocket 是雙向、延遲最低，但要處理連線管理與水平擴展（sticky session 或訊息代理）。
- **多台伺服器的 WebSocket**：訪客連在 A 機、客服連在 B 機，訊息要透過 Redis Pub/Sub 或 RabbitMQ 轉送，Spring 用 `enableStompBrokerRelay` 處理。
- **轉接時要帶上下文**：客服人員看到的是完整對話（包含 AI 的回答），不用請顧客重講一次。
- **何時自動轉真人**：本站讓模型依提示判斷並呼叫 `request_human`（客訴、退換貨、指定到貨日、超出範圍）。也可以加上程式規則，例如 AI 連續降級、偵測到負面情緒時主動轉接。
