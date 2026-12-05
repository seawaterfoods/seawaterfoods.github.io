# Email 通知與 Outbox

下單、付款、出貨、取消都會寄通知信。寄信不是下單本身的一部分，所以用「事件」解耦：訂單模組只負責發布事件，通知模組訂閱後寄信。寄信失敗也不會讓訂單失敗。

所有信件先寫入 `outbox`（寄信紀錄），後台「✉️ 寄信紀錄」可以看到完整內容。

## 流程

```mermaid
sequenceDiagram
  participant O as orders 模組
  participant Bus as ctx.publish
  participant N as notify 模組
  participant DB as outbox 表
  participant M as MailApp
  O->>O: 鎖內建立訂單
  O->>Bus: publish('order:created', order)（鎖外）
  Bus->>N: 呼叫訂閱者
  N->>N: 組信件內容
  alt Live 模式且 MAIL_ENABLED、非 .example 網域
    N->>M: MailApp.sendEmail()
    M-->>N: 成功 / 失敗
  else Demo 模式或示範網域
    N->>N: 不寄出，只記錄
  end
  N->>DB: 寫入 {to, subject, body, status}
  Note over Bus,N: 訂閱者丟出的例外會被 publish 接住並記錄，<br/>不影響已建立的訂單
```

## 本站實作

訂閱事件（`backend/core/modules/notify.js`）：

```js
ctx.subscribe('order:created', function (e) {
  if (!e.order.email) return;
  ctx.sendMail(e.order.email, '【海味鮮市】訂單 ' + e.order.order_id + ' 已成立', 內容);
});

ctx.subscribe('order:status', function (e) {
  if (['已付款', '已出貨', '已取消'].indexOf(e.to) < 0) return;
  ctx.sendMail(...);
});
```

先記錄、再嘗試寄出：

```js
ctx.sendMail = function (to, subject, body) {
  var row = { id: ..., to: to, subject: subject, body: body, status: 'logged' };
  if (ctx.deps.mail && !/\.example$/i.test(to)) {          // RFC 2606 保留網域不寄
    try { ctx.deps.mail({ to: to, subject: subject, body: body }); row.status = 'sent'; }
    catch (e) { row.status = 'failed: ' + e.message; }
  }
  ctx.repo.insert('outbox', row);
};
```

事件匯流排（`backend/core/service.js`）會接住訂閱者的例外：

```js
publish: function (event, payload) {
  (subscribers[event] || []).forEach(function (fn) {
    try { fn(payload); } catch (e) { deps.logError(e); }   // 寄信失敗不影響主流程
  });
}
```

GAS 端的 `deps.mail`：

```js
mail: function (m) {
  if (props.getProperty('MAIL_ENABLED') !== 'true') throw new Error('MAIL_ENABLED 未開啟');
  MailApp.sendEmail({ to: m.to, subject: m.subject, body: m.body, name: '海味鮮市（示範）' });
}
```

**GAS 的限制**：個人帳號 MailApp 每日約 100 封，所以預設關閉，需要在 Script Properties 設 `MAIL_ENABLED=true` 才會真的寄。

## Java 對照

交易提交後才非同步寄信：

```java
public record OrderCreatedEvent(String orderId) {}

@Service
@RequiredArgsConstructor
public class OrderService {
    private final ApplicationEventPublisher events;

    @Transactional
    public OrderDto create(...) {
        ...
        events.publishEvent(new OrderCreatedEvent(order.getOrderId()));
        return dto;
    }
}

@Component
@RequiredArgsConstructor
public class OrderMailListener {
    private final JavaMailSender mailSender;

    @Async                                                            // 不佔用請求執行緒
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT) // 交易成功才寄
    public void onCreated(OrderCreatedEvent e) {
        var msg = new SimpleMailMessage();
        msg.setTo(...);
        msg.setSubject("【海味鮮市】訂單 " + e.orderId() + " 已成立");
        msg.setText(...);
        mailSender.send(msg);
    }
}
```

更可靠的做法是 **Transactional Outbox Pattern**：寄信需求和訂單寫在同一個交易裡，再由排程或 CDC 送出，保證「訂單成立就一定會寄信」：

```java
@Transactional
public OrderDto create(...) {
    orderRepository.save(order);
    outboxRepository.save(OutboxMessage.mail(order.getEmail(), "訂單已成立", body));   // 同一個交易
}

@Scheduled(fixedDelay = 10_000)
@Transactional
public void dispatch() {
    for (var m : outboxRepository.findTop50ByStatusOrderByCreatedAt(Status.PENDING)) {
        try {
            mailSender.send(m.toMail());
            m.markSent();
        } catch (MailException e) {
            m.markRetry(e.getMessage());        // 累計次數，超過上限標記失敗並告警
        }
    }
}
```

需要更高吞吐量時，outbox 可以改送到 RabbitMQ / Kafka，由獨立的通知服務消費。

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `ctx.publish()` / `subscribe()` | `ApplicationEventPublisher` / `@EventListener` | 模組解耦 |
| 鎖外發布事件 | `@TransactionalEventListener(AFTER_COMMIT)` | 交易成功才通知 |
| 同步執行訂閱者 | `@Async` | 不拖慢回應 |
| `outbox` 表 | Transactional Outbox Pattern | 可追蹤、可重送 |
| `try/catch` 不影響主流程 | 同上 | 通知是次要流程 |
| `MailApp.sendEmail` | `JavaMailSender` / SES / SendGrid | 寄信實作 |
| `MAIL_ENABLED` 開關 | `@ConditionalOnProperty` / Profile | 測試環境不寄真信 |
| `.example` 不寄 | 測試信箱白名單 / MailHog | 避免誤寄 |

## 面試重點

- **為什麼不在下單交易裡直接寄信？** 寄信慢而且可能失敗。放在交易內會拉長鎖定時間；交易 rollback 時信卻已經寄出去，就會通知一筆不存在的訂單。
- **AFTER_COMMIT 也有缺點**：交易提交後、寄信前如果服務掛掉，信就永遠不會寄。Outbox Pattern 把「要寄信」這件事和訂單寫在同一個交易裡，再由背景程序保證送出（至少一次）。
- **至少一次就可能重複**：重送可能導致收到兩封信。對信件通常可以接受；對扣款、出貨這類動作就要在接收端做冪等。
- **本站的 outbox 是簡化版**：GAS 沒有交易，outbox 寫入與訂單寫入不是原子性的，主要用途是讓寄信可追蹤、可在後台檢視。
- **大量寄信**：要控制速率（郵件伺服器有限流）、要有重試緩衝，失敗要能查到原因，這也是 outbox 表存在的價值。
