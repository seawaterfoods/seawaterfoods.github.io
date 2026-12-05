# AI 追蹤：可查驗的推理過程

LLM 的回答不能只看結果。客人說「AI 跟我說還有貨，結果沒有」時，要能查出模型當時看到什麼、叫了哪個工具、工具回了什麼。

所以每一次 AI 回覆都會寫一筆 `ai_traces`，後台「🔍 AI 追蹤」可以逐步檢視；在「💬 客服」裡，每則 AI 訊息旁的「🔍 追蹤」可以直接跳過去。同一頁也能看目前的 system prompt 與工具定義。

這個功能參考 [linyork/customer-service](https://github.com/linyork/customer-service) 的 `AiTrace.gs`。

## 流程

```mermaid
flowchart LR
  S["start<br/>trace_id、客人訊息"] --> I["input<br/>prompt 長度、帶入的歷史、工具清單"]
  I --> L1["llm 第 1 輪<br/>模型、耗時、token、HTTP 嘗試、決定叫的工具"]
  L1 --> T["tool<br/>參數、結果、成功與否、耗時"]
  T --> L2["llm 第 2 輪"]
  L2 --> O["output<br/>最後回覆、狀態 ok / degraded / fallback"]
  O --> DB[("ai_traces<br/>摘要欄位＋steps JSON")]
  DB --> A["後台 AI 追蹤"]
  CM["chat_messages.trace_id"] -.-> A
```

## 本站實作

每個環節都往 `trace.steps` 推一筆：

```js
// backend/core/modules/chat.js
var trace = startTrace(tctx, text);
trace.steps.push({ type: 'input', system_prompt_chars: system.length, history: ..., tools: [...] });

// 每一輪模型
traceLlm(trace, turn, withTools, attempts, res, ms);    // attempts：每次 HTTP 嘗試（含重試、備援）

// 每一次工具
trace.steps.push({ type: 'tool', name: name, args: args, ok: result.ok, ms: ..., result: clip(JSON.stringify(result), 3000) });

// 收尾
var traceId = finishTrace(trace, reply, status);       // 寫入 ai_traces
addMessage(visitorId, 'ai', source, reply, traceId);    // 訊息連到追蹤
```

三個實作細節：

- **追蹤不能影響客服**：寫入失敗只記錄錯誤，不丟例外。
- **大小限制**：Google Sheets 一個儲存格最多 5 萬字，所以每個欄位都會截斷，總長度超過 45,000 字時再壓縮工具結果與歷史。
- **權限**：追蹤裡有對話內容與工具結果，只有管理員 API 能讀；訪客端的訊息不會帶 `trace_id`。

狀態的意義：

| 狀態 | 意義 |
|---|---|
| `ok` | 主要模型正常回覆 |
| `degraded` | LLM 失敗或沒收斂，改由規則式模型回覆 |
| `fallback` | 全部失敗，回固定的道歉訊息 |

## Java 對照

Spring AI 內建 Micrometer Observation，模型呼叫、工具呼叫都會產生 span，可以送到 Zipkin / Tempo / Langfuse：

```properties
management.tracing.sampling.probability=1.0
spring.ai.chat.observations.log-prompt=true        # 開發環境才開，避免個資進日誌
spring.ai.chat.observations.log-completion=true
```

需要存成業務資料（例如後台要看、客訴要查）時，可以自己寫 Advisor：

```java
@Component
@RequiredArgsConstructor
public class TraceAdvisor implements CallAdvisor {
    private final AiTraceRepository traces;

    @Override
    public ChatClientResponse adviseCall(ChatClientRequest req, CallAdvisorChain chain) {
        var started = System.nanoTime();
        var res = chain.nextCall(req);
        var usage = res.chatResponse().getMetadata().getUsage();
        traces.save(AiTrace.builder()
                .conversationId((String) req.context().get("visitorId"))
                .prompt(req.prompt().getContents())
                .reply(res.chatResponse().getResult().getOutput().getText())
                .tokensIn(usage.getPromptTokens()).tokensOut(usage.getCompletionTokens())
                .elapsedMs(Duration.ofNanos(System.nanoTime() - started).toMillis())
                .build());
        return res;
    }

    @Override public String getName() { return "trace"; }
    @Override public int getOrder() { return Ordered.LOWEST_PRECEDENCE; }
}
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `ai_traces` 表 | 自訂 Advisor + Repository | 業務層可查的紀錄 |
| `steps` 陣列 | Observation span / Langfuse trace | 一次請求的每個步驟 |
| `attempts` | resilience4j 事件 / HTTP client metrics | 重試與備援看得見 |
| `tokens_in / out` | `Usage` metadata、Micrometer 指標 | 成本監控 |
| `chat_messages.trace_id` | trace id 寫進業務資料 | 從結果追到過程 |
| 截斷、只給管理員看 | 日誌遮罩、存取控制 | prompt 裡可能有個資 |

## 面試重點

- **LLM 應用的可觀測性**：除了一般 API 的延遲、錯誤率，還要看 token 用量（成本）、工具呼叫成功率、降級比例，以及「回答依據是什麼」。
- **追蹤是除錯與改進的依據**：看到模型常常叫錯工具，就修工具描述；常常降級，就換模型或調整逾時。參考專案就是靠這類紀錄發現模型會猜錯商品編號，才加上品名比對。
- **隱私**：prompt 和工具結果可能含個資，追蹤要有保存期限、存取控制，正式環境的日誌不應記錄完整 prompt。
