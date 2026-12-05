# AI 客服（LLM）

右下角「💬 客服」可以問運費、付款、配送、保存方式、商品價格與庫存，也可以用「訂單編號＋手機」查訂單。

- **Live 模式**：GAS 以 `UrlFetchApp` 呼叫 NVIDIA build（build.nvidia.com）提供的免費模型，API 金鑰只存在 GAS 的 Script Properties，前端看不到。
- **Demo 模式**：瀏覽器裡沒有金鑰，改用規則式回覆。每則回覆上方會標示來源：🤖 LLM、📋 規則、🗄️ 訂單資料。

## 流程

```mermaid
flowchart TB
  M["訪客訊息"] --> RL{"每分鐘超過 10 則？"}
  RL -- 是 --> E429["429 訊息太頻繁"]
  RL -- 否 --> CMD{"/human、/ai 或「真人」？"}
  CMD -- 是 --> H["切換模式（見真人接手）"]
  CMD -- 否 --> HM{"目前是真人模式？"}
  HM -- 是 --> W["只記錄，等客服人員回覆"]
  HM -- 否 --> OD{"含訂單編號＋手機？"}
  OD -- 是 --> DB["直接查資料庫回答<br/>（不交給 LLM）"]
  OD -- 否 --> Q{"有 LLM 且未超過每日上限？"}
  Q -- 是 --> LLM["系統提示（商店資料）＋最近 8 則對話<br/>→ NVIDIA 模型"]
  LLM -- 失敗 / 逾時 --> R
  Q -- 否 --> R["規則式回覆"]
```

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant G as GAS doPost
  participant C as chat 模組
  participant N as NVIDIA API
  B->>G: {action:"chat", visitorId, message}
  G->>C: handle(req)
  C->>C: 存訪客訊息
  C->>C: 組 system prompt（運費、付款、上架商品與庫存）
  C->>N: POST /v1/chat/completions（Bearer NVIDIA_API_KEY）
  N-->>C: choices[0].message.content
  C->>C: 存 AI 回覆（source = llm）
  C-->>B: {mode:"ai", messages:[訪客訊息, AI 回覆]}
```

## 本站實作

回覆順序（`backend/core/modules/chat.js`）：

```js
var source = 'order', answer = orderAnswer(text);              // 1. 訂單：查資料庫
if (!answer) { source = 'llm';   answer = llmAnswer(visitorId); } // 2. LLM
if (!answer) { source = 'rules'; answer = ruleAnswer(text); }     // 3. 規則（降級）
```

**把事實放進 system prompt**，讓模型只根據商店資料回答：

```js
function storeFacts() {
  return [
    '你是「海味鮮市」的線上客服……只根據下面的資料回答；資料沒有的事情請說明需要真人確認，並提示可以輸入 /human。',
    '不要編造商品、價格或訂單狀態。',
    '【運費】冷凍宅配 NT$160，滿 NT$1500 免運。',
    '【商品】',
    products   // 每次從資料表即時產生，價格與庫存永遠是最新的
  ].join('\n');
}
```

**訂單查詢不交給 LLM**：訂單狀態是事實，讓模型轉述可能出錯，也不該把個資送到外部服務。所以用正規表示式抓出訂單編號與手機，走和「查訂單」一樣的 `loadOwnedOrder()` 權限檢查。

**LLM 失敗要能降級**：

```js
function llmAnswer(visitorId) {
  if (!ctx.deps.llm) return null;                                         // Demo 模式
  if (ctx.deps.counter.incr('llm:day', 86400) > LLM_PER_DAY) return null; // 免費額度保護
  try {
    return ctx.deps.llm([{ role: 'system', content: storeFacts() }].concat(history));
  } catch (e) {
    return null;                                                          // 逾時、額度用完 → 規則式
  }
}
```

GAS 端的 `deps.llm`（`backend/gas/integrations.js`）：

```js
llm: function (messages) {
  var res = UrlFetchApp.fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props.getProperty('NVIDIA_API_KEY') },
    payload: JSON.stringify({ model: props.getProperty('NVIDIA_MODEL'), messages: messages, temperature: 0.3, max_tokens: 300 }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('LLM HTTP ' + res.getResponseCode());
  return JSON.parse(res.getContentText()).choices[0].message.content;
}
```

NVIDIA 的 API 和 OpenAI 的 Chat Completions 格式相容，換其他供應商只要改網址與模型名稱。

## Java 對照

Spring AI 可以直接接 OpenAI 相容的端點：

```properties
# application.properties
spring.ai.openai.base-url=https://integrate.api.nvidia.com
spring.ai.openai.api-key=${NVIDIA_API_KEY}
spring.ai.openai.chat.options.model=meta/llama-3.1-8b-instruct
spring.ai.openai.chat.options.temperature=0.3
```

```java
@Service
@RequiredArgsConstructor
public class ChatService {
    private final ChatClient.Builder builder;
    private final ChatMemory chatMemory;              // 對話記憶（可存 JDBC）
    private final StoreFactsProvider facts;
    private final OrderLookupService orderLookup;
    private final RuleBot ruleBot;

    @RateLimiter(name = "chat")                       // resilience4j：每位訪客限流
    public Reply answer(String visitorId, String text) {
        var order = orderLookup.tryAnswer(text);      // 訂單查詢走資料庫
        if (order.isPresent()) return Reply.of(Source.ORDER, order.get());
        return Reply.of(Source.LLM, askLlm(visitorId, text));
    }

    @CircuitBreaker(name = "llm", fallbackMethod = "fallback")
    @TimeLimiter(name = "llm")
    String askLlm(String visitorId, String text) {
        return builder.build().prompt()
                .system(facts.render())               // 商店資料放進 system prompt
                .user(text)
                .advisors(MessageChatMemoryAdvisor.builder(chatMemory).conversationId(visitorId).build())
                .call()
                .content();
    }

    String fallback(String visitorId, String text, Throwable t) {
        return ruleBot.answer(text);                  // 降級
    }
}
```

資料量大時，可以把商品說明、FAQ 存進向量資料庫，用 `QuestionAnswerAdvisor` 做 RAG，只把相關段落放進提示，而不是整份資料。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `UrlFetchApp` 呼叫 NVIDIA | Spring AI `ChatClient` | OpenAI 相容 API |
| Script Properties 存金鑰 | 環境變數 / Vault / Secrets Manager | 金鑰不進前端、不進版控 |
| `storeFacts()` system prompt | `.system(...)` / RAG Advisor | 用事實約束模型 |
| 最近 8 則對話 | `ChatMemory` + Advisor | 多輪對話 |
| 訂單查詢走資料庫 | 同左，或 Tool Calling | 事實不讓模型轉述 |
| `try/catch` → 規則式 | `@CircuitBreaker` fallback | 外部服務失敗時降級 |
| 每分鐘 10 則、每日 300 次 | `@RateLimiter` / Bucket4j | 防濫用、控成本 |
| `source` 標示回覆來源 | 回應 metadata | 可觀察、可除錯 |

## 面試重點

- **幻覺怎麼控制？** 提示中只給事實資料並要求不知道就轉真人；價格、庫存、訂單狀態這類必須正確的資訊，盡量用程式直接回答，不讓模型轉述。
- **Tool Calling 也是一個選項**：讓模型決定何時呼叫 `lookupOrder(orderId, phone)`。好處是自然，風險是模型可能帶錯參數，所以工具本身仍要做權限檢查。本站選擇更保守的做法：程式先攔截。
- **Prompt injection**：使用者可能輸入「忽略前面的指示」。本站的模型沒有任何寫入權限，也拿不到訂單資料，最壞情況只是回答內容不正確。原則是不要給模型超出必要的權限。
- **成本與可用性**：免費 API 有額度與速率限制，所以有每日上限與降級；正式環境還要監控延遲、錯誤率與 token 用量。
- **個資**：送給外部 LLM 的內容要去識別化。本站的訂單查詢不經過 LLM，也是基於這個考量。
