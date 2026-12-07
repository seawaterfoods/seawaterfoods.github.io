# AI 客服（ReAct 工具迴圈）

右下角「💬 客服」可以找商品、查價格庫存、查詢與取消訂單，Telegram 上還能直接下單。AI 處理不了的會轉真人。

設計參考 [linyork/customer-service](https://github.com/linyork/customer-service)（GAS + NVIDIA NIM 的 AI 客服），核心原則有三個：

- **AI 不能編造**：商品、庫存、訂單狀態只能來自工具結果。商品不放進 prompt，因為庫存會變。
- **身分由系統注入**：工具拿到的「這位客人是誰」是系統給的，不是模型的參數，模型無法冒用別人查單。
- **AI 可查驗**：每次回覆都留下追蹤紀錄，見「AI 追蹤」說明。

兩種模式用同一個迴圈：

- **Live 模式**：GAS 呼叫 NVIDIA build 的免費模型，API Key 只存在 Script Properties。
- **Demo 模式**：瀏覽器裡沒有金鑰，改用「規則式模型」。它和 LLM 介面相同（也會回 `tool_calls`），所以工具迴圈與追蹤一樣能看。Live 模式的 LLM 失敗時也用它降級。

客服會依客人使用的語言回覆（見「多國語系」說明）。

## 流程

```mermaid
flowchart TB
  M["客人訊息"] --> RL{"10 分鐘超過 20 則？"}
  RL -- 是 --> E429["請稍後再試"]
  RL -- 否 --> CMD{"/start /orders /human /ai？"}
  CMD -- 是 --> C["直接處理，不花 LLM 額度"]
  CMD -- 否 --> HM{"真人模式？"}
  HM -- 是 --> W["只記錄，通知店家"]
  HM -- 否 --> P["system prompt（規則＋FAQ）<br/>＋最近 8 則歷史＋這則訊息"]
  P --> L["模型（帶工具定義）"]
  L -- "tool_calls" --> T["執行工具<br/>身分由系統注入"]
  T -- "結果 {ok, ...}" --> L
  L -- "文字" --> O["回覆客人＋寫入 AI 追蹤"]
  L -- "5 輪仍未收斂 / 失敗" --> F["降級：規則式模型跑同一個迴圈"]
  F --> O
```

一個實際的例子（客人問「干貝還有貨嗎」）：

```mermaid
sequenceDiagram
  participant U as 客人
  participant C as chat 模組
  participant M as 模型
  participant T as 工具
  U->>C: 干貝還有貨嗎
  C->>M: system + 歷史 + 訊息 + 7 個工具定義
  M-->>C: tool_calls: search_products({keyword:"干貝"})
  C->>T: execute(name, args, tctx)
  T-->>C: {ok:true, products:[{name:"北海道生食級干貝", stock:6, ...}]}
  C->>M: ...＋assistant(tool_calls)＋tool(結果)
  M-->>C: 「北海道生食級干貝還有 6 盒，NT$1,880 …」
  C-->>U: 回覆
```

## 本站實作

**工具**（`backend/core/modules/chat-tools.js`）以 OpenAI function calling 格式定義：

| 工具 | 用途 | 保護 |
|---|---|---|
| `search_products` / `get_product` | 查商品、價格、庫存 | 只回上架商品 |
| `create_order` | 代客下單 | 必須先讓客人確認摘要；比對編號與品名；冪等 |
| `list_my_orders` | 這個對話中下的單 | 依系統注入的對話身分過濾 |
| `lookup_order` / `cancel_order` | 查詢、取消 | 不是自己的單要提供手機；取消走訂單狀態機 |
| `request_human` | 轉真人 | 切換模式並通知店家 |

**身分注入**：模型只能給 `order_id`、`phone` 這些參數，「這位客人是誰」由系統傳入：

```js
// chat.js：tctx 由系統建立，模型碰不到
var tctx = { visitorId: visitorId, user: user, channel: s.channel };
var result = ctx.chatTools.execute(name, args, tctx);

// chat-tools.js
function ownsOrder(o, tctx) {
  return (o.chat_session && o.chat_session === tctx.visitorId) || (tctx.user && o.user_id === tctx.user.id);
}
```

**下單前比對編號與品名**：模型只看得到文字歷史，看不到上一輪的工具結果，可能記錯編號。參考專案實際踩過這個問題（模型猜錯編號，訂到別本書），所以工具要求同時給品名，對不上就拒絕：

```js
if (!p || (have.indexOf(want) < 0 && want.indexOf(have) < 0)) {
  return '商品編號與品名不符：P001 是「台灣白蝦（大）」，不是「北海道干貝」。請先用 search_products 查出正確編號，並且不要告訴客人已下單。';
}
```

**ReAct 迴圈**（`backend/core/modules/chat.js`）：

```js
for (var turn = 1; turn <= MAX_TURNS; turn++) {
  var isLast = turn === MAX_TURNS;
  var res = model.chat(messages, { tools: isLast ? null : defs });   // 最後一輪不帶工具，逼它回文字
  if (!res) return null;                                               // → 降級
  var calls = res.message.tool_calls || [];
  if (!calls.length) return cleanText(res.message.content);           // 收斂
  messages.push({ role: 'assistant', content: null, tool_calls: calls });
  calls.forEach(function (c) {
    var result = ctx.chatTools.execute(c.function.name, JSON.parse(c.function.arguments), tctx);
    messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result) });
  });
}
```

**模型呼叫的保護**（`backend/gas/integrations.js`，做法來自參考專案的 `NvidiaService.gs`）：

- 只有 429、5xx、連線例外才重試（2 秒、4 秒退避）；其他 4xx 是請求本身有問題，重試沒用
- 重試前先看剩餘執行時間（GAS 單次上限 6 分鐘），不夠就放棄
- 主模型失敗改用備援模型（`NVIDIA_FALLBACK_MODEL`）
- 清掉模型偶爾混進正文的 `<think>…</think>`

**回給模型的訂單不含個資**：`slimOrder()` 只有編號、狀態、品項、金額，沒有手機與地址。

## Java 對照

Spring AI 可以直接接 OpenAI 相容的 NVIDIA 端點，工具用 `@Tool` 定義，系統身分用 `ToolContext` 傳入：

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

    @Tool(description = "搜尋上架商品，回傳價格與庫存")
    List<ProductDto> searchProducts(@ToolParam(description = "關鍵字", required = false) String keyword) {
        return products.search(keyword);
    }

    @Tool(description = "用訂單編號查詢訂單；不是自己的單需要手機")
    OrderSummary lookupOrder(String orderId, @ToolParam(required = false) String phone, ToolContext tc) {
        var visitor = (String) tc.getContext().get("visitorId");     // 系統注入，模型無法指定
        return orders.lookupForChat(orderId, phone, visitor);        // 擁有權檢查在 Service 層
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
                .content();                    // Spring AI 內部會執行工具迴圈
    }

    String ruleBased(String visitorId, String text, Throwable t) { return ruleBot.reply(visitorId, text); }
}
```

重試與備援可以交給 resilience4j：`@Retry`（只對 429/5xx 重試）、`@TimeLimiter`，備援模型則注入第二個 `ChatModel`。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `chatTools.definitions()` | `@Tool` 方法 | 工具定義 |
| `tctx`（系統注入） | `ToolContext` | 身分不讓模型決定 |
| 自己寫的 ReAct 迴圈 | `ChatClient.tools(...)` 內建迴圈 | 模型 → 工具 → 模型 |
| 最多 5 輪、最後一輪不帶工具 | `maxToolCalls` / 自訂 Advisor | 避免無限迴圈 |
| 重試＋備援模型 | `@Retry` + 第二個 `ChatModel` | 可用性 |
| 規則式模型降級 | `@CircuitBreaker` fallback | 外部服務失敗時 |
| FAQ 放 prompt、商品用工具 | 靜態知識 vs. 即時資料 | 會變的資料不放 prompt |
| `slimOrder()` | DTO 投影 | 送外部 LLM 的資料去識別化 |
| 10 分鐘 20 則、每日 300 次 | `@RateLimiter` / Bucket4j | 防濫用、控成本 |

## 面試重點

- **為什麼用工具而不是把資料放 prompt？** 會變動的資料（庫存、訂單狀態）放 prompt 會過期，模型會拿舊數字回答。工具讓模型每次都查最新資料，而且回答可以追溯到某一次查詢。
- **模型呼叫工具也要做權限檢查**：工具等於開放給模型的 API。參數是模型產生的，可能被 prompt injection 誘導，所以身分不能當參數，必須由系統注入，權限檢查放在工具內部。
- **危險動作要人類確認**：下單、取消都在提示中要求先取得客人明確同意；系統層面再加上品名比對與冪等，不完全依賴模型守規矩。
- **為什麼最後一輪不帶工具？** 模型可能一直想查東西，不帶工具就只能回文字，迴圈一定會結束。
- **降級策略**：LLM 失敗時不是直接回錯誤，而是用規則式模型處理常見問題，常見問題仍然能得到正確答案。
