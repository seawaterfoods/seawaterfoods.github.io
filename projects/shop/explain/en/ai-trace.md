# AI traces: replies you can audit

You can't judge an LLM by its answers alone. When a customer says "the AI told me it was in stock, but it wasn't", you need to find out what the model saw, which tool it called, and what the tool returned.

So every AI reply writes a row to `ai_traces`, and "🔍 AI traces" in the admin console shows it step by step. In "💬 Support", the "🔍 Trace" link next to each AI message jumps straight there. The same page also shows the current system prompt and tool definitions.

This feature is adapted from `AiTrace.gs` in [linyork/customer-service](https://github.com/linyork/customer-service).

## Flow

```mermaid
flowchart LR
  S["start<br/>trace_id, customer message"] --> I["input<br/>prompt length, history included, tool list"]
  I --> L1["llm turn 1<br/>model, time, tokens, HTTP attempts, tools chosen"]
  L1 --> T["tool<br/>arguments, result, success, time"]
  T --> L2["llm turn 2"]
  L2 --> O["output<br/>final reply, status ok / degraded / fallback"]
  O --> DB[("ai_traces<br/>summary columns + steps JSON")]
  DB --> A["Admin: AI traces"]
  CM["chat_messages.trace_id"] -.-> A
```

## Implementation

Each stage pushes an entry onto `trace.steps`:

```js
// backend/core/modules/chat.js
var trace = startTrace(tctx, text);
trace.steps.push({ type: 'input', system_prompt_chars: system.length, history: ..., tools: [...] });

// every model turn
traceLlm(trace, turn, withTools, attempts, res, ms);    // attempts: every HTTP try (retries, fallback)

// every tool call
trace.steps.push({ type: 'tool', name: name, args: args, ok: result.ok, ms: ..., result: clip(JSON.stringify(result), 3000) });

// wrap up
var traceId = finishTrace(trace, reply, status);       // write to ai_traces
addMessage(visitorId, 'ai', source, reply, traceId);    // the message links to its trace
```

Three implementation details:

- **Tracing must never break support:** a failed write only logs the error; it doesn't throw.
- **Size limits:** a Google Sheets cell holds at most 50,000 characters, so every field is clipped, and if the total goes over 45,000 the tool results and history are compressed further.
- **Access:** traces contain conversations and tool results, so only admin APIs can read them; messages sent to visitors never include a `trace_id`.

What the statuses mean:

| Status | Meaning |
|---|---|
| `ok` | The main model answered normally |
| `degraded` | The LLM failed or didn't converge; the rule-based model answered |
| `fallback` | Everything failed; a fixed apology was returned |

## Java Equivalent

Spring AI has built-in Micrometer observations: model calls and tool calls produce spans you can send to Zipkin / Tempo / Langfuse:

```properties
management.tracing.sampling.probability=1.0
spring.ai.chat.observations.log-prompt=true        # development only, keep personal data out of logs
spring.ai.chat.observations.log-completion=true
```

When traces must be business data (the admin console reads them, complaints are investigated with them), write an advisor:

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

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `ai_traces` table | Custom advisor + repository | Records the business can query |
| `steps` array | Observation spans / Langfuse trace | Every step of one request |
| `attempts` | resilience4j events / HTTP client metrics | Retries and fallback are visible |
| `tokens_in / out` | `Usage` metadata, Micrometer metrics | Cost monitoring |
| `chat_messages.trace_id` | Trace ID stored with business data | From result back to process |
| Clipping, admin-only access | Log masking, access control | Prompts may contain personal data |

## Interview Points

- **Observability for LLM apps:** besides the usual API latency and error rate, watch token usage (cost), tool-call success rate, fallback rate, and what each answer was based on.
- **Traces drive debugging and improvement:** if the model keeps calling the wrong tool, fix the tool description; if it keeps falling back, change the model or the timeouts. The reference project found that the model guessed product IDs this way, which is why name matching was added.
- **Privacy:** prompts and tool results may contain personal data, so traces need a retention period and access control, and production logs shouldn't record full prompts.
