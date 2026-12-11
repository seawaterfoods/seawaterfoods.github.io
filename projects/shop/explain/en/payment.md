# Simulated card payments

Payments here are simulated: the backend validates the card format, decides success or failure from the test card number, and on success marks the order paid. Real payment processing is built very differently, so this note puts the two side by side.

Test cards: `4242 4242 4242 4242` approves, `4000 0000 0000 0002` is declined, `4000 0000 0000 9995` has insufficient funds.

## Flow

**This site (simulated)**

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as payOrder
  participant DB as Sheets
  B->>S: {order_id, card:{number, exp, cvc}}
  S->>S: Ownership check (member or mobile)
  S->>S: Already paid? → return success (idempotent)
  S->>S: Failures ≥ 5? → 429
  S->>S: Luhn, expiry, CVC checks
  S->>S: Outcome from the test card number
  S->>DB: Write payments (brand + last four only)
  alt Approved
    S->>DB: transitionOrder → paid
    S-->>B: {order, payment}
  else Declined
    S-->>B: 402 PAYMENT_DECLINED
  end
```

**Real payments (token / prime model)**

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant SDK as Gateway frontend SDK<br/>(iframe fields)
  participant M as Store backend
  participant G as Payment gateway
  participant I as Issuer (3DS ACS)
  B->>SDK: Enter card (never touches the store)
  SDK->>G: card number
  G-->>SDK: one-time prime / token
  SDK-->>B: prime
  B->>M: {order_id, prime}
  M->>M: Amount comes from the order
  M->>G: Pay by Prime (amount, order number, merchant key)
  G-->>M: 3DS required, here's the URL
  M-->>B: Redirect to 3DS
  B->>I: OTP / biometric check
  I-->>G: result
  G-->>B: Back to the store's result page (informational only)
  G->>M: Payment notification (webhook, signed)
  M->>M: Verify signature, idempotent update, change order status
  M-->>G: 200 OK (otherwise the gateway resends)
  Note over M,G: Daily reconciliation: match orders and amounts against the gateway's records
```

## Implementation

```js
// backend/core/modules/payment.js (excerpt)
ctx.route('payOrder', 'public', function (req, user) {
  var o = ctx.loadOwnedOrder(req.order_id, user, req.phone);

  if (o.status === '已付款' || ...) return { order: view, alreadyPaid: true };   // idempotent
  if (o.status !== '待付款') throw ctx.error('CONFLICT', 'Can’t be paid');

  var card = validateCard(req.card);      // Luhn, MM/YY not expired, 3-digit CVC (4 for AMEX)
  var scenario = SCENARIOS[card.number] || { ok: true };

  ctx.repo.insert('payments', {
    payment_id: 'PAY' + randomHex(12),
    amount: Number(o.total),              // the amount comes from the order; the client can't set it
    card_brand: card.brand,
    card_last4: card.last4,               // the full number and CVC are never stored
    result: scenario.ok ? 'success' : 'declined'
  });
  if (!scenario.ok) throw ctx.error('PAYMENT_DECLINED', scenario.message);

  return { order: ctx.transitionOrder(o.order_id, '已付款', { type: 'payment', name: 'Simulated payment' }) };
});
```

The Luhn check digit:

```js
function luhn(num) {
  var sum = 0, dbl = false;
  for (var i = num.length - 1; i >= 0; i--) {
    var d = Number(num[i]);
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}
```

**The gap between this site and real payments:** here the card number reaches the backend (GAS). In the real world that isn't allowed unless the store passes a PCI DSS audit. That's why the page clearly says to use test cards only.

**Concurrent payments**: everything from re-reading the order status, counting declines and writing the payment record to marking the order paid runs inside `ctx.withLock`. When two payment requests arrive together, the second sees "paid" inside the lock and returns success without charging again, and the 5-decline limit can't be bypassed with parallel requests. The GAS lock is re-entrant, so calling `transitionOrder` inside it doesn't deadlock.

**Personal data in the response**: only the member who owns the order or a full admin gets the full delivery details. Someone paying (or retrying) with just the order number and mobile gets the masked view, the same rule as `cancelOrder` and `lookupOrder`.

## Java Equivalent

The store backend calls the gateway with the prime and handles notifications:

```java
@Service
@RequiredArgsConstructor
public class PaymentService {
    private final OrderRepository orderRepository;
    private final PaymentRepository paymentRepository;
    private final GatewayClient gateway;                 // built on RestClient / WebClient

    @Transactional
    public PayResult payByPrime(String orderId, String prime, Long userId) {
        var order = orderRepository.findByOrderIdAndUserId(orderId, userId)
                .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "Order not found"));
        if (order.isPaid()) return PayResult.alreadyPaid(order);
        order.assertPayable();

        var payment = paymentRepository.save(Payment.pending(order));   // record first, then call out
        var res = gateway.payByPrime(new PrimeRequest(prime, order.getTotal(), order.getOrderId(),
                payment.getId()));                                       // our own ID as the idempotency key
        payment.applyGatewayResponse(res);
        if (res.requires3ds()) return PayResult.redirect(res.paymentUrl());
        if (res.success()) order.transitionTo(OrderStatus.PAID, Actor.payment(), res.recTradeId());
        return PayResult.of(order, payment);
    }
}
```

```java
// Payment notification (webhook)
@PostMapping("/api/payments/notify")
public ResponseEntity<Void> notify(@RequestBody String raw,
                                   @RequestHeader("X-Signature") String signature) {
    if (!signer.verify(raw, signature)) return ResponseEntity.status(401).build();   // verify signature
    var event = objectMapper.readValue(raw, GatewayNotify.class);
    paymentService.applyNotify(event);       // idempotent: skip if the transaction is already final
    return ResponseEntity.ok().build();      // 200 so the gateway stops resending
}

@Transactional
public void applyNotify(GatewayNotify e) {
    var payment = paymentRepository.findByGatewayTradeIdForUpdate(e.tradeId()).orElseThrow();
    if (payment.isFinal()) return;                                     // already handled
    if (e.amount() != payment.getAmount()) throw new IllegalStateException("Amount mismatch");
    payment.complete(e);
    payment.getOrder().transitionTo(OrderStatus.PAID, Actor.payment(), e.tradeId());
}
```

```java
// Card masking: logs and database keep only the last four
public static String mask(String pan) {
    return "*".repeat(pan.length() - 4) + pan.substring(pan.length() - 4);
}
```

## Concept Mapping

| This site (simulated) | Real payments / Spring | Notes |
|---|---|---|
| Card number validated on the backend | Frontend SDK swaps it for a prime / token | The card never passes through the store, shrinking PCI DSS scope |
| Luhn check | SDK checks instantly + gateway checks | Catches typos; not a security control |
| Test card decides the outcome | Issuer authorization | |
| (none) | 3-D Secure | Cardholder authentication, liability shift |
| Result returned directly | Return page (informational) + webhook (authoritative) | Users may close the page; the notification is reliable |
| `alreadyPaid` idempotency | Unique transaction ID + final-state check | Notifications get resent |
| Amount from the order | Same, plus re-checking the amount on notification | Prevents tampering |
| `card_last4` | Masking / tokenization | Never store the full number or CVC |
| Limit of 5 failures | Fraud rules, rate limits | Stops card testing |
| (none) | Daily reconciliation batch | Match against the gateway's records |

## Interview Points

- **Why is the webhook authoritative?** After paying, users may close the browser or lose their connection, so the return page never loads. Server-to-server notifications are resent until they get a 200, so handling them must verify signatures and be idempotent.
- **What if a transaction is stuck in between?** The gateway call times out and you don't know whether it succeeded. Don't treat it as failed and let the user pay again (they could be charged twice). Query the gateway by transaction ID, or wait for the notification and re-check on a schedule.
- **What does 3-D Secure do?** The issuer authenticates the cardholder (OTP, app approval). Once it passes, fraud chargebacks become the issuer's liability (liability shift). The store, the gateway, the card network's directory server and the issuer's ACS each play a part.
- **Reconciliation:** download the gateway's transactions daily and match each against your orders by status and amount, catching "the gateway says paid but the order isn't" and the reverse. It's the last line of defense in a payment system.
- **PCI DSS:** storing, processing or transmitting card numbers puts you in audit scope. Iframe fields or a redirect payment page, so card numbers only touch the gateway, is the most common way for stores to shrink scope.
