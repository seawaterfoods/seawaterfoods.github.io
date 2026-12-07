# Email notifications and the outbox

Placing, paying for, shipping and cancelling an order all send a notification email. Sending email isn't part of placing the order itself, so the two are decoupled with events: the orders module only publishes an event, and the notify module subscribes and sends the email. A failed email never fails the order.

Every email is written to the `outbox` (mail log) first; Admin → "✉️ Mail log" shows the full content.

## Flow

```mermaid
sequenceDiagram
  participant O as orders module
  participant Bus as ctx.publish
  participant N as notify module
  participant DB as outbox table
  participant M as MailApp
  O->>O: Create the order inside the lock
  O->>Bus: publish('order:created', order) (outside the lock)
  Bus->>N: call subscribers
  N->>N: build the email
  alt Live mode with MAIL_ENABLED, not an .example address
    N->>M: MailApp.sendEmail()
    M-->>N: success / failure
  else Demo mode or a sample address
    N->>N: don't send, just record
  end
  N->>DB: write {to, subject, body, status}
  Note over Bus,N: Exceptions from subscribers are caught and logged by publish,<br/>so the order that was already created is unaffected
```

## Implementation

Subscribing to events (`backend/core/modules/notify.js`):

```js
ctx.subscribe('order:created', function (e) {
  if (!e.order.email) return;
  ctx.sendMail(e.order.email, '[Seawater Market] Order ' + e.order.order_id + ' placed', content);
});

ctx.subscribe('order:status', function (e) {
  if (['已付款', '已出貨', '已取消'].indexOf(e.to) < 0) return;   // paid, shipped, cancelled
  ctx.sendMail(...);
});
```

Record first, then try to send:

```js
ctx.sendMail = function (to, subject, body) {
  var row = { id: ..., to: to, subject: subject, body: body, status: 'logged' };
  if (ctx.deps.mail && !/\.example$/i.test(to)) {          // RFC 2606 reserved domains are never sent
    try { ctx.deps.mail({ to: to, subject: subject, body: body }); row.status = 'sent'; }
    catch (e) { row.status = 'failed: ' + e.message; }
  }
  ctx.repo.insert('outbox', row);
};
```

The event bus (`backend/core/service.js`) catches subscriber exceptions:

```js
publish: function (event, payload) {
  (subscribers[event] || []).forEach(function (fn) {
    try { fn(payload); } catch (e) { deps.logError(e); }   // a failed email doesn't affect the main flow
  });
}
```

`deps.mail` in GAS:

```js
mail: function (m) {
  if (props.getProperty('MAIL_ENABLED') !== 'true') throw new Error('MAIL_ENABLED is off');
  MailApp.sendEmail({ to: m.to, subject: m.subject, body: m.body, name: 'Seawater Market (demo)' });
}
```

**GAS limits:** MailApp on a personal account sends about 100 emails a day, so sending is off by default. Set `MAIL_ENABLED=true` in Script Properties to actually send.

## Java Equivalent

Send asynchronously, only after the transaction commits:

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

    @Async                                                            // don't hold the request thread
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT) // send only if the transaction succeeded
    public void onCreated(OrderCreatedEvent e) {
        var msg = new SimpleMailMessage();
        msg.setTo(...);
        msg.setSubject("[Seawater Market] Order " + e.orderId() + " placed");
        msg.setText(...);
        mailSender.send(msg);
    }
}
```

The more reliable approach is the **transactional outbox pattern**: the email request is written in the same transaction as the order, then a scheduler or CDC sends it, guaranteeing that every placed order gets its email:

```java
@Transactional
public OrderDto create(...) {
    orderRepository.save(order);
    outboxRepository.save(OutboxMessage.mail(order.getEmail(), "Order placed", body));   // same transaction
}

@Scheduled(fixedDelay = 10_000)
@Transactional
public void dispatch() {
    for (var m : outboxRepository.findTop50ByStatusOrderByCreatedAt(Status.PENDING)) {
        try {
            mailSender.send(m.toMail());
            m.markSent();
        } catch (MailException e) {
            m.markRetry(e.getMessage());        // count attempts; past the limit, mark failed and alert
        }
    }
}
```

For higher throughput, the outbox can feed RabbitMQ / Kafka, consumed by a separate notification service.

## Concept Mapping

| This site | Java / Spring | Notes |
|---|---|---|
| `ctx.publish()` / `subscribe()` | `ApplicationEventPublisher` / `@EventListener` | Decouple modules |
| Publish outside the lock | `@TransactionalEventListener(AFTER_COMMIT)` | Notify only after success |
| Subscribers run synchronously | `@Async` | Don't slow the response |
| `outbox` table | Transactional outbox pattern | Traceable, resendable |
| `try/catch` keeps the main flow safe | Same | Notifications are secondary |
| `MailApp.sendEmail` | `JavaMailSender` / SES / SendGrid | Sending mail |
| `MAIL_ENABLED` switch | `@ConditionalOnProperty` / profile | No real mail from test environments |
| `.example` never sent | Test inbox allowlist / MailHog | Avoid stray emails |

## Interview Points

- **Why not send email inside the order transaction?** Email is slow and can fail. Inside the transaction it stretches lock time, and if the transaction rolls back after the email went out, you've announced an order that doesn't exist.
- **AFTER_COMMIT has a gap too:** if the service dies after commit but before sending, the email never goes out. The outbox pattern writes "send this email" in the same transaction as the order, and a background process guarantees delivery (at least once).
- **At least once means possible duplicates:** a resend can deliver two emails. That's usually fine for email; for charges or shipments the receiving side must be idempotent.
- **This site's outbox is simplified:** GAS has no transactions, so writing the outbox and the order isn't atomic. Its main purpose is making email traceable and visible in the console.
- **Bulk email:** control the rate (mail servers throttle), buffer retries, and make failures diagnosable. That's what the outbox table is for.
