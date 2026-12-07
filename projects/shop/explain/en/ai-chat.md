# AI support agent (ReAct tool loop)

"💬 Support" at the bottom right can find products, check prices and stock, and look up or cancel orders; on Telegram it can even place orders. Anything the AI can't handle goes to a person.

The design is adapted from [linyork/customer-service](https://github.com/linyork/customer-service) (an AI support agent on GAS + NVIDIA NIM), with three core principles:

- **The AI can't make things up:** products, stock and order status come only from tool results. Products aren't in the prompt, because stock changes.
- **Identity is injected by the system:** "who this customer is" reaches the tools from the system, not as a model argument, so the model can't look up someone else's orders.
- **The AI is auditable:** every reply leaves a trace; see "AI traces".

Both modes use the same loop:

- **Live mode:** GAS calls a free model on NVIDIA build. The API key lives only in Script Properties.
- **Demo mode:** the browser has no key, so a rule-based model stands in. It has the same interface as the LLM (it returns `tool_calls` too), so the tool loop and traces still work. Live mode also falls back to it when the LLM fails.

The agent replies in the customer's language (see "Internationalization").

## Flow

```mermaid
flowchart TB
  M["Customer message"] --> RL{"More than 20 in 10 minutes?"}
  RL -- yes --> E429["Try again later"]
  RL -- no --> CMD{"/start /orders /human /ai?"}
  CMD -- yes --> C["Handle directly, no LLM quota used"]
  CMD -- no --> HM{"Human mode?"}
  HM -- yes --> W["Just record it and notify the store"]
  HM -- no --> P["system prompt (rules + FAQ)<br/>+ last 8 messages + this message"]
  P --> L["Model (with tool definitions)"]
  L -- "tool_calls" --> T["Run tools<br/>identity injected by the system"]
  T -- "result {ok, ...}" --> L
  L -- "text" --> O["Reply to the customer + write an AI trace"]
  L -- "no answer after 5 turns / failure" --> F["Fallback: rule-based model runs the same loop"]
  F --> O
```

A real example (the customer asks "Are the scallops in stock?"):

```mermaid
sequenceDiagram
  participant U as Customer
  participant C as chat module
  participant M as Model
  participant T as Tools
  U->>C: Are the scallops in stock?
  C->>M: system + history + message + 7 tool definitions
  M-->>C: tool_calls: search_products({keyword:"干貝"})
  C->>T: execute(name, args, tctx)
  T-->>C: {ok:true, products:[{name:"北海道生食級干貝", stock:6, ...}]}
  C->>M: ...+ assistant(tool_calls) + tool(result)
  M-->>C: "Yes, 6 boxes of Hokkaido scallops left, NT$1,880…"
  C-->>U: reply
```

## Implementation

**Tools** (`backend/core/modules/chat-tools.js`) are defined in OpenAI function-calling format:

| Tool | Purpose | Safeguards |
|---|---|---|
| `search_products` / `get_product` | Products, prices, stock | Listed products only |
| `create_order` | Order on the customer's behalf | Customer must confirm a summary first; ID and name must match; idempotent |
| `list_my_orders` | Orders placed in this conversation | Filtered by the system-injected conversation identity |
| `lookup_order` / `cancel_order` | Look up, cancel | Someone else's order needs the mobile; cancelling goes through the order state machine |
| `request_human` | Hand off to a person | Switches mode and notifies the store |

**Identity injection:** the model can only supply arguments like `order_id` and `phone`; who the customer is comes from the system:

```js
// chat.js: tctx is built by the system; the model can't touch it
var tctx = { visitorId: visitorId, user: user, channel: s.channel, lang: lang };
var result = ctx.chatTools.execute(name, args, tctx);

// chat-tools.js
function ownsOrder(o, tctx) {
  return (o.chat_session && o.chat_session === tctx.visitorId) || (tctx.user && o.user_id === tctx.user.id);
}
```

**Product ID and name must match before ordering:** the model only sees the text history, not earlier tool results, so it can misremember IDs. The reference project hit exactly this (the model guessed an ID and ordered the wrong book), so the tool requires the name too and refuses on a mismatch:

```js
if (!p || (have.indexOf(want) < 0 && want.indexOf(have) < 0)) {
  return 'Product ID and name don’t match: P001 is "Taiwan white shrimp", not "Hokkaido scallops". Use search_products to find the right ID, and don’t tell the customer the order is placed.';
}
```

**The ReAct loop** (`backend/core/modules/chat.js`):

```js
for (var turn = 1; turn <= MAX_TURNS; turn++) {
  var isLast = turn === MAX_TURNS;
  var res = model.chat(messages, { tools: isLast ? null : defs, lang: tctx.lang });   // no tools on the last turn forces text
  if (!res) return null;                                               // → fallback
  var calls = res.message.tool_calls || [];
  if (!calls.length) return cleanText(res.message.content);           // done
  messages.push({ role: 'assistant', content: null, tool_calls: calls });
  calls.forEach(function (c) {
    var result = ctx.chatTools.execute(c.function.name, JSON.parse(c.function.arguments), tctx);
    messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result) });
  });
}
```

**Protecting model calls** (`backend/gas/integrations.js`, approach from the reference project's `NvidiaService.gs`):

- Retry only on 429, 5xx and connection errors (2 s, then 4 s backoff); other 4xx errors mean the request itself is wrong, so retrying won't help
- Check the remaining execution time before retrying (GAS allows 6 minutes per run), and give up if it's too short
- If the main model fails, try the fallback model (`NVIDIA_FALLBACK_MODEL`)
- Strip `<think>…</think>` blocks that sometimes leak into the reply

**Orders sent to the model contain no personal data:** `slimOrder()` has only the number, status, items and amounts, no mobile or address.

## Java Equivalent

Spring AI can talk to NVIDIA's OpenAI-compatible endpoint directly. Tools are defined with `@Tool`, and system identity is passed through `ToolContext`:

```properties
spring.ai.openai.base-url=https://integrate.api.nvidia.com
spring.ai.openai.api-key=${NVIDIA_API_KEY}
spring.ai.openai.chat.options.model=nvidia/nemotron-3.5-lightning-30b-a3b
```

```java
@Component
@RequiredArgsConstructor
class ShopTools {
    private final ProductService products;
    private final OrderService orders;

    @Tool(description = "Search listed products; returns price and stock")
    List<ProductDto> searchProducts(@ToolParam(description = "keyword", required = false) String keyword) {
        return products.search(keyword);
    }

    @Tool(description = "Look up an order by number; someone else's order needs the mobile")
    OrderSummary lookupOrder(String orderId, @ToolParam(required = false) String phone, ToolContext tc) {
        var visitor = (String) tc.getContext().get("visitorId");     // injected by the system; the model can't set it
        return orders.lookupForChat(orderId, phone, visitor);        // ownership check lives in the service
    }
}

@Service
@RequiredArgsConstructor
public class ChatService {
    private final ChatClient chatClient;
    private final ShopTools tools;
    private final ChatMemory memory;

    @CircuitBreaker(name = "llm", fallbackMethod = "ruleBased")
    public String reply(String visitorId, String text) {
        return chatClient.prompt()
                .system(promptFactory.system())
                .user(text)
                .tools(tools)
                .toolContext(Map.of("visitorId", visitorId))
                .advisors(MessageChatMemoryAdvisor.builder(memory).conversationId(visitorId).build())
                .call()
                .content();                    // Spring AI runs the tool loop internally
    }

    String ruleBased(String visitorId, String text, Throwable t) { return ruleBot.reply(visitorId, text); }
}
```

Retries and fallback can go to resilience4j: `@Retry` (only on 429/5xx), `@TimeLimiter`, and a second injected `ChatModel` for the fallback model.

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `chatTools.definitions()` | `@Tool` methods | Tool definitions |
| `tctx` (system-injected) | `ToolContext` | The model doesn't decide identity |
| Hand-written ReAct loop | Built-in loop in `ChatClient.tools(...)` | Model → tools → model |
| At most 5 turns, no tools on the last | `maxToolCalls` / custom advisor | Prevents endless loops |
| Retry + fallback model | `@Retry` + a second `ChatModel` | Availability |
| Rule-based fallback | `@CircuitBreaker` fallback | When the external service fails |
| FAQ in the prompt, products via tools | Static knowledge vs. live data | Changing data stays out of the prompt |
| `slimOrder()` | DTO projection | De-identify data sent to an external LLM |
| 20 per 10 minutes, 300 per day | `@RateLimiter` / Bucket4j | Prevent abuse, control cost |

## Interview Points

- **Why tools instead of putting data in the prompt?** Changing data (stock, order status) goes stale in a prompt and the model answers with old numbers. Tools make the model fetch fresh data every time, and every answer traces back to a specific query.
- **Tool calls need access checks too:** tools are APIs opened to the model. Its arguments are model-generated and can be steered by prompt injection, so identity can't be an argument; it must be injected by the system, with permission checks inside the tools.
- **Risky actions need human confirmation:** the prompt requires explicit customer consent before ordering or cancelling, and the system adds name matching and idempotency, so it doesn't rely on the model behaving.
- **Why no tools on the last turn?** A model might keep wanting to look things up; without tools it can only answer in text, so the loop always ends.
- **Fallback strategy:** when the LLM fails, the customer doesn't get an error; the rule-based model handles common questions, which still get correct answers.
