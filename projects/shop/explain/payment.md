# 模擬金流：信用卡付款

本站的付款是模擬的：後端驗證卡號格式後，依測試卡號決定成功或失敗，成功就把訂單改為「已付款」。真實金流的架構差很多，這篇把兩者並列說明。

測試卡號：`4242 4242 4242 4242` 成功、`4000 0000 0000 0002` 拒絕、`4000 0000 0000 9995` 餘額不足。

## 流程

**本站（模擬）**

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant S as payOrder
  participant DB as Sheets
  B->>S: {order_id, card:{number, exp, cvc}}
  S->>S: 擁有者檢查（會員或手機）
  S->>S: 已付款？→ 直接回成功（冪等）
  S->>S: 失敗次數 ≥ 5？→ 429
  S->>S: Luhn、到期日、CVC 驗證
  S->>S: 依測試卡號決定結果
  S->>DB: payments 寫入（只存卡別＋末四碼）
  alt 成功
    S->>DB: transitionOrder → 已付款
    S-->>B: {order, payment}
  else 失敗
    S-->>B: 402 PAYMENT_DECLINED
  end
```

**真實金流（Token / Prime 模式）**

```mermaid
sequenceDiagram
  autonumber
  participant B as 瀏覽器
  participant SDK as 金流前端 SDK<br/>（iframe 欄位）
  participant M as 商店後端
  participant G as 金流閘道
  participant I as 發卡行（3DS ACS）
  B->>SDK: 輸入卡號（卡號不經過商店）
  SDK->>G: 卡號
  G-->>SDK: 一次性 prime / token
  SDK-->>B: prime
  B->>M: {order_id, prime}
  M->>M: 金額由訂單決定
  M->>G: Pay by Prime（金額、訂單編號、商店金鑰）
  G-->>M: 需要 3DS 驗證，回傳驗證網址
  M-->>B: 導向 3DS 頁面
  B->>I: OTP / 生物辨識驗證
  I-->>G: 驗證結果
  G-->>B: 導回商店的結果頁（只能當參考）
  G->>M: 付款結果通知（Webhook，含簽章）
  M->>M: 驗簽、冪等處理、改訂單狀態
  M-->>G: 200 OK（否則閘道會重送）
  Note over M,G: 每日對帳：以閘道的交易檔核對訂單與金額
```

## 本站實作

```js
// backend/core/modules/payment.js（節錄）
ctx.route('payOrder', 'public', function (req, user) {
  var o = ctx.loadOwnedOrder(req.order_id, user, req.phone);

  if (o.status === '已付款' || ...) return { order: view, alreadyPaid: true };   // 冪等
  if (o.status !== '待付款') throw ctx.error('CONFLICT', '無法付款');

  var card = validateCard(req.card);      // Luhn、MM/YY 未過期、CVC 3 碼（AMEX 4 碼）
  var scenario = SCENARIOS[card.number] || { ok: true };

  ctx.repo.insert('payments', {
    payment_id: 'PAY' + randomHex(12),
    amount: Number(o.total),              // 金額來自訂單，前端無法指定
    card_brand: card.brand,
    card_last4: card.last4,               // 完整卡號與 CVC 不落地
    result: scenario.ok ? 'success' : 'declined'
  });
  if (!scenario.ok) throw ctx.error('PAYMENT_DECLINED', scenario.message);

  return { order: ctx.transitionOrder(o.order_id, '已付款', { type: 'payment', name: '模擬金流' }) };
});
```

Luhn 檢查碼：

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

**本站與真實金流的差距**：本站的卡號會送到後端（GAS），這在真實世界是不被允許的，商店要通過 PCI DSS 稽核才能接觸卡號。所以頁面上明確標示只能輸入測試卡號。

**併發付款**：從重讀訂單狀態、計算失敗次數、寫入付款紀錄到改成「已付款」，整段包在 `ctx.withLock` 裡。兩個付款請求同時進來時，第二個在鎖內會看到「已付款」並直接回成功，不會重複扣款；失敗 5 次的上限也無法用併發繞過。GAS 的鎖可重入，裡面再呼叫 `transitionOrder` 不會卡住。

**回傳的個資**：只有會員本人或完整管理員拿到完整收件資料；只憑訂單編號＋手機付款（或重送付款）的人拿遮罩版，規則和 `cancelOrder`、`lookupOrder` 一致。

## Java 對照

商店後端以 prime 呼叫閘道，並處理付款通知：

```java
@Service
@RequiredArgsConstructor
public class PaymentService {
    private final OrderRepository orderRepository;
    private final PaymentRepository paymentRepository;
    private final GatewayClient gateway;                 // 以 RestClient / WebClient 實作

    @Transactional
    public PayResult payByPrime(String orderId, String prime, Long userId) {
        var order = orderRepository.findByOrderIdAndUserId(orderId, userId)
                .orElseThrow(() -> new ShopException(ErrorCode.NOT_FOUND, "查無此訂單"));
        if (order.isPaid()) return PayResult.alreadyPaid(order);
        order.assertPayable();

        var payment = paymentRepository.save(Payment.pending(order));   // 先記錄，再呼叫外部
        var res = gateway.payByPrime(new PrimeRequest(prime, order.getTotal(), order.getOrderId(),
                payment.getId()));                                       // 用自己的交易序號當冪等鍵
        payment.applyGatewayResponse(res);
        if (res.requires3ds()) return PayResult.redirect(res.paymentUrl());
        if (res.success()) order.transitionTo(OrderStatus.PAID, Actor.payment(), res.recTradeId());
        return PayResult.of(order, payment);
    }
}
```

```java
// 付款結果通知（Webhook）
@PostMapping("/api/payments/notify")
public ResponseEntity<Void> notify(@RequestBody String raw,
                                   @RequestHeader("X-Signature") String signature) {
    if (!signer.verify(raw, signature)) return ResponseEntity.status(401).build();   // 驗簽
    var event = objectMapper.readValue(raw, GatewayNotify.class);
    paymentService.applyNotify(event);       // 冪等：同一筆交易已是終態就直接略過
    return ResponseEntity.ok().build();      // 回 200，閘道才不會重送
}

@Transactional
public void applyNotify(GatewayNotify e) {
    var payment = paymentRepository.findByGatewayTradeIdForUpdate(e.tradeId()).orElseThrow();
    if (payment.isFinal()) return;                                     // 已處理過
    if (e.amount() != payment.getAmount()) throw new IllegalStateException("金額不符");
    payment.complete(e);
    payment.getOrder().transitionTo(OrderStatus.PAID, Actor.payment(), e.tradeId());
}
```

```java
// 卡號遮罩：日誌與資料庫都只留末四碼
public static String mask(String pan) {
    return "*".repeat(pan.length() - 4) + pan.substring(pan.length() - 4);
}
```

## 概念對照

| 本站（模擬） | 真實金流 / Spring | 說明 |
|---|---|---|
| 卡號送到後端驗證 | 前端 SDK 換 prime / token | 卡號不經過商店，降低 PCI DSS 範圍 |
| Luhn 檢查 | 前端 SDK 即時檢查 + 閘道檢查 | 擋輸入錯誤，不是安全機制 |
| 測試卡號決定結果 | 發卡行授權 | |
| （無） | 3-D Secure 驗證 | 持卡人身分驗證，責任轉移 |
| 直接回傳結果 | 導回頁（參考）+ Webhook（為準） | 使用者可能關掉頁面，通知才可靠 |
| `alreadyPaid` 冪等 | 交易序號唯一鍵 + 終態判斷 | 通知會重送 |
| 金額取自訂單 | 同左，且通知時再比對金額 | 防竄改 |
| `card_last4` | 遮罩 / Token 化 | 不存完整卡號與 CVC |
| 失敗 5 次限制 | 風控規則、速率限制 | 防盜刷測卡 |
| （無） | 每日對帳批次 | 以閘道交易檔核對 |

## 面試重點

- **為什麼結果要以 Webhook 為準？** 使用者付款後可能直接關掉瀏覽器、網路中斷，導回頁就不會發生。伺服器對伺服器的通知會重送到收到 200 為止，所以通知處理必須驗簽而且冪等。
- **交易卡在中間態怎麼辦？** 呼叫閘道逾時，不知道成功或失敗。不能直接當失敗讓使用者重刷（可能重複扣款），要用交易序號向閘道查詢，或等通知、排程重新確認。
- **3-D Secure 在做什麼？** 由發卡行驗證持卡人（OTP、App 確認），通過後盜刷的拒付責任由發卡行承擔（責任轉移）。流程中商店、閘道、卡組織的 Directory Server、發卡行的 ACS 各有角色。
- **對帳**：每天下載閘道的交易明細，與自己的訂單逐筆核對狀態與金額，找出「閘道成功但訂單未付款」或反過來的差異，這是金流系統的最後一道防線。
- **PCI DSS**：只要儲存、處理或傳輸卡號就在稽核範圍內。用 iframe 欄位或導轉付款頁，讓卡號只經過閘道，是商店最常見的降低範圍做法。
