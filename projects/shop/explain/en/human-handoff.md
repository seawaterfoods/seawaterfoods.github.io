# Human handoff

Questions the AI can't answer (a specific delivery date, a particular return) need to reach a person. The handoff happens when a visitor types `/human`, or when the AI decides a person is needed (a complaint, a return, a delivery date) and calls the `request_human` tool. Admins see the unread count in Admin → "💬 Support", reply, and press "Hand back to AI" when done.

The demo data already contains a conversation waiting for a person; log in as admin to see it.

## Flow

```mermaid
stateDiagram-v2
  [*] --> AI: first message
  AI --> Human: visitor types /human
  AI --> Human: AI calls the request_human tool
  AI --> Human: an admin replies (takes over)
  Human --> AI: visitor types /ai
  Human --> AI: admin presses "Hand back to AI"
  note right of Human: The AI stops replying<br/>visitor messages add to the unread count
```

```mermaid
sequenceDiagram
  participant V as Visitor's browser
  participant S as chat module
  participant T as Telegram (admin)
  participant A as Admin console
  V->>S: chat "/human"
  S->>S: mode = human, unread + 1
  S->>T: 🙋 so-and-so wants a person (if configured)
  S-->>V: system message "You're now connected"
  loop every 4 seconds
    V->>S: chatHistory {after: last message id}
    S-->>V: new messages (usually none)
  end
  A->>S: adminChatSessions (every 5 seconds)
  A->>S: adminChatMessages → unread = 0
  A->>S: adminChatReply "Sure, we can do that"
  V->>S: chatHistory
  S-->>V: [Agent: Sure, we can do that]
  A->>S: adminChatRelease
  S->>S: mode = ai
```

## Implementation

The mode lives in `chat_sessions.mode`, and each message has a `role`: `user`, `ai`, `agent` (a support agent) or `system`.

```js
// backend/core/modules/chat.js: shared by the /human command and the request_human tool
ctx.chatHandoff = function (visitorId, reason) {
  touch(visitorId, { mode: 'human', unread: Number(s.unread || 0) + 1 });
  ctx.publish('chat:handoff', { visitorId: visitorId, name: s.name, reason: reason });
  notifyAgent('🙋 Customer wants a person\nCustomer: ' + s.name + '\nReason: ' + reason);   // sent to Telegram as a store notice
};

if (s.mode === 'human') {                                   // human mode: the AI stays quiet, just record
  touch(visitorId, { unread: Number(s.unread || 0) + 1 });
  notifyAgent('💬 ' + s.name + ': ' + text);
  return { mode: 'human', messages: [visitorMessage] };
}
```

Agent replies become part of the AI's later conversation history, as assistant messages marked "(human agent)", so after the handoff back the model knows what the person promised:

```js
.map(function (m) {
  return { role: m.role === 'user' ? 'user' : 'assistant', content: m.role === 'agent' ? '(human agent) ' + m.content : m.content };
});
```

An admin reply takes over the conversation:

```js
ctx.route('adminChatReply', 'admin', function (req, user) {
  touch(visitorId, { mode: 'human', unread: 0 });
  addMessage(visitorId, 'agent', user.name, text);
  if (s.channel === 'telegram') ctx.deps.telegramSend(chatId, '👩‍💼 Agent: ' + text);  // reply on the channel it came from
});
```

**Why polling?** A GAS web app only handles plain HTTP requests: no WebSocket, no server-sent events. So in human mode the frontend calls `chatHistory {after: lastId}` every 4 seconds and gets only what's new.

**Visitor identity:** the browser generates a 96-bit random visitor ID with `crypto.getRandomValues()` and keeps it in localStorage; it works as the conversation's pass. IDs starting with `tg_` are reserved for Telegram and only the server (`meta.trusted`) may use them, so nobody can hijack a Telegram user's conversation.

**Replies to Telegram customers**: by default an admin reply is only saved to the conversation and isn't forwarded to Telegram (set `TELEGRAM_AGENT_REPLY=true` to forward it). The Live demo admin is read-only and can't take over chats.

## Java Equivalent

Production systems usually push in real time over WebSocket (STOMP):

```java
@Configuration
@EnableWebSocketMessageBroker
public class WsConfig implements WebSocketMessageBrokerConfigurer {
    public void registerStompEndpoints(StompEndpointRegistry r) { r.addEndpoint("/ws"); }
    public void configureMessageBroker(MessageBrokerRegistry r) {
        r.enableSimpleBroker("/topic", "/queue");          // with several servers, use a RabbitMQ / Redis relay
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
        ws.convertAndSend("/topic/chat/" + visitorId, out.messages());   // push to the visitor
        if (out.handoff()) ws.convertAndSend("/topic/agents", out.session()); // push to the agent console
    }

    @MessageMapping("/agent/{visitorId}")
    @PreAuthorize("hasRole('ADMIN')")
    public void onAgent(@DestinationVariable String visitorId, ChatIn msg, Principal agent) {
        var m = chat.agentReply(visitorId, agent.getName(), msg.text());
        ws.convertAndSend("/topic/chat/" + visitorId, List.of(m));
    }
}
```

When the server only needs to push one way, SSE is simpler:

```java
@GetMapping(path = "/api/chat/{visitorId}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
public SseEmitter stream(@PathVariable String visitorId) {
    return chatEvents.subscribe(visitorId);    // emitter.send(...) when a message arrives
}
```

The mode as an enum:

```java
public enum ChatMode { AI, HUMAN }

@Transactional
public Reply receive(String visitorId, String text) {
    var s = sessions.findById(visitorId).orElseGet(() -> sessions.save(ChatSession.open(visitorId)));
    s.addUserMessage(text);
    if (isHandoff(text)) { s.handoff(); events.publishEvent(new HandoffRequested(s.getId())); return Reply.system("Connected to an agent"); }
    if (s.getMode() == ChatMode.HUMAN) { s.incrementUnread(); return Reply.none(); }
    return aiReply(s, text);
}
```

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| Frontend `chatHistory` every 4 seconds | WebSocket (STOMP) / SSE | GAS only allows polling |
| `after: lastId` increments | Message sequence / cursor | Fetch only new data |
| `chat_sessions.mode` | `ChatMode` enum | Conversation state |
| `unread` count | Same / Redis counter | Reminder in the console |
| `ctx.publish('chat:handoff')` | `ApplicationEvent` / message queue | Notify whoever is on duty |
| Telegram notice | Slack / LINE Notify / PagerDuty | On-call alerts |
| `meta.trusted` reserves `tg_` | Verify identity per channel | Don't trust identities the frontend claims |
| Console refreshes every 5 seconds | Subscribe to `/topic/agents` | Live updates for agents |

## Interview Points

- **Polling, long polling, SSE or WebSocket?** Polling is simplest but wastes requests; long polling cuts empty responses; SSE suits one-way server push over plain HTTP; WebSocket is two-way with the lowest latency, but you must manage connections and horizontal scaling (sticky sessions or a message broker).
- **WebSocket across several servers:** the visitor is connected to server A and the agent to server B, so messages travel through Redis pub/sub or RabbitMQ; Spring handles it with `enableStompBrokerRelay`.
- **Carry the context over:** the agent sees the whole conversation, including the AI's answers, so the customer doesn't have to repeat themselves.
- **When to hand off automatically:** here the model decides from the prompt and calls `request_human` (complaints, returns, delivery dates, out-of-scope questions). You can add code rules too, such as handing off after repeated fallbacks or when negative sentiment is detected.
