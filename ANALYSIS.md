# ANALYSIS.md

## 2A: Code Review of the Junior Developer's Webhook Handler

### How I approached it

A webhook in InvoiceFlow is not a notification. It is an instruction that can move money: mark a payment completed, credit a recipient, reverse a debit, or change an invoice's status. A handler can look correct in normal testing and still lose or create money under retries, concurrency, and partial failure.

Take a ₦500,000 invoice. The customer pays, InvoiceFlow debits the customer and holds the funds in a clearing account, and the provider later reports success. If that notification is processed twice, the recipient receives ₦1,000,000 against a ₦500,000 payment. The risk is not duplicate HTTP requests. It is that each real financial event must produce its financial effect exactly once.

My guiding rule: a webhook is evidence of an external event, not permission to change financial records. I must authenticate it, check it against my own records, and apply its effect safely and once.

Issues are ordered by severity: first, those that let money be stolen or created; then, those that corrupt state under failure or concurrency; then, those that weaken audit and operations.

Ledger notation: each posting is a set of signed entries that sum to zero. I show them as `account: ±amount` so the direction of money is clear.

## Issues that let money be stolen or created

### 1. The signature is never verified

**Junior's code:**

```typescript
const signature = req.headers['x-webhook-signature'];
if (!signature) {
  return res.status(401).send('Missing signature');
}
```

**What:** The code checks that a signature header exists, not that it is valid. `x-webhook-signature: banana` passes.

**Why it matters in payments:** The endpoint is public. Anyone who learns the URL can send `{"reference":"PAY-12345","status":"completed","amount":500000}` and have a recipient credited for a payment that never happened. A valid-looking payment reference is not proof the provider sent it.

**Fix:** Compute `HMAC-SHA256(webhook_secret, rawBody)` and compare it to the header with `crypto.timingSafeEqual()` (checking buffer lengths first, since it throws on a mismatch). Timing-safe comparison matters because plain `===` returns faster when early characters differ, which lets an attacker guess a signature gradually. Reject failures with HTTP 401.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `verifySignature()`
- **Invocation:** `handleWebhook()`, before `createOrFindEvent()`.
- **Mechanism:** HMAC-SHA256 verification using `crypto.timingSafeEqual()`.

**Verification:**

- Sent a webhook with an invalid signature.
- API returned HTTP 401.
- Confirmed that the webhook event was not persisted.

### 2. The handler uses the parsed body, so a correct signature check is impossible

**Junior's code:**

```typescript
const payload = req.body;
```

**What:** `req.body` is already parsed JSON. A signature covers the exact bytes the provider sent. Re-serializing changes whitespace and key order, so verification either fails on valid requests or gets quietly disabled to make things work.

**Why it matters:** Either genuine payment confirmations are rejected, or the team removes verification to stop the failures and leaves the endpoint open.

**Fix:** Preserve the raw body for this route before any JSON parser runs, verify against those bytes, then parse. In NestJS this means preserving the raw request bytes for the webhook route. Middleware order matters because a global JSON parser that consumes the stream first breaks verification.

**Implementation in InvoiceFlow:**

- **Files:** `src/main.ts`, `src/webhooks/webhooks.controller.ts`
- **Middleware:** `express.raw()` on `/webhooks/provider`, with the default NestJS body parser disabled.
- **Controller:** `handleProviderWebhook()` verifies that `req.body` is a `Buffer`.
- **Processing:** JSON is parsed from the raw bytes, while the original `Buffer` is passed to `WebhooksService.handleWebhook()`.

### 3. No idempotency: a repeated webhook pays or refunds twice

**Junior's code:** Every call runs `UPDATE accounts SET balance = balance + $1 ...` with no check whether this event was already applied.

**What:** Providers retry on timeouts and uncertain deliveries. Nothing here recognises a repeat.

**Why it matters:** Delivery of the same completed webhook twice credits the recipient twice, creating money that was never debited from anyone. Delivery of the same failed webhook twice refunds the sender twice.

**Fix:** Two layers:

1. **Event level:** Store each event with a unique constraint on the provider's event ID, enforced by the database, not an application-level "check then insert". A duplicate hits the constraint and does nothing. If a provider sends no event ID, I would dedupe on a hash of the raw body or on reference plus status.
2. **Financial-operation level:** Every ledger posting carries a unique business reference such as `payment:PAY-12345:settlement` or `payment:PAY-12345:reversal`. Even if two different events refer to the same payment, the same settlement cannot be posted twice.

**Implementation in InvoiceFlow:**

- **Schema:** `WebhookEvent.providerEventId` is required and uniquely constrained.
- **File:** `src/webhooks/webhooks.service.ts`
- **Validation:** `handleWebhook()` rejects missing or blank event IDs before event persistence.
- **Deduplication:** `createOrFindEvent()` uses the unique provider event ID to identify previously received events.
- **Payload integrity:** SHA-256 `bodyHash` comparison detects event ID reuse with a different payload and returns HTTP 409 Conflict.
- **Retry handling:** Failed events and stale `RECEIVED` events can be reclaimed using conditional database updates.
- **Financial protection:** `processEvent()` locks the payment row and only processes payments in the `PROCESSING` state.

**Verification:**

- First delivery: HTTP 200.
- Duplicate delivery: HTTP 200 with `duplicate: true`.
- Same event ID with a different payload: HTTP 409 Conflict.

### 4. No state-transition check: stale or out-of-order events create money

**Junior's code:** The handler acts on `payload.status` and never looks at the transaction's current status.

**What:** Webhooks can arrive late or out of order. Any status the provider sends is applied.

**Why it matters:** If `completed` is processed and a stale `failed` arrives afterwards, the recipient is credited and the sender is refunded, so the same ₦500,000 exists twice. In the other direction, a failed payment could be flipped to completed and paid out.

**Fix:** Define the lifecycle explicitly (`initiated → processing → completed | failed`) and allow only those transitions. Enforce it atomically with a conditional update:

```sql
UPDATE payments
SET status = 'completed'
WHERE id = $1 AND status = 'processing';
```

Only proceed if one row was affected. A repeat or invalid transition changes zero rows and does nothing, which also helps with idempotency. If the provider sends conflicting terminal events, I would keep both events and flag the payment for reconciliation instead of guessing. I also treat failed and reversed as different: failed means the attempt did not succeed, while a reversal compensates a movement that already happened.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `processEvent()`
- **Concurrency protection:** Acquires a row-level lock using `SELECT ... FOR UPDATE`.
- **State validation:** Only payments with `PROCESSING` status can be settled or reversed.
- **Terminal-state protection:** Payments already marked `COMPLETED` or `FAILED` are ignored.
- **Transaction safety:** The payment status update and corresponding ledger entries execute within the same database transaction.

**Verification:**

- Sent a `payment.failed` webhook for an already `COMPLETED` payment.
- API returned HTTP 200 with `ignored: true`.
- Payment remained `COMPLETED`.
- No reversal ledger transaction was created.

### 5. It credits the amount from the request, and ignores currency

**Junior's code:** `[payload.amount, transaction.rows[0].recipient_account_id]` on success, but `transaction.rows[0].amount` on failure.

**What:** The credit uses a number from the incoming request instead of the amount we stored when the payment was created. The two branches are also inconsistent, and currency is never compared.

**Why it matters:** A valid signature only proves the request came from the provider, not that its contents match our payment. If our record says ₦500,000 and the webhook says ₦5,000,000, the junior's code pays ₦5,000,000. In a multi-currency system, an amount in the wrong currency is a silent mis-credit.

**Fix:** Always credit the stored amount and currency. Compare the payload's amount and currency to our record; on mismatch, do not apply the financial effect. Record the event with a reason (for example `AMOUNT_MISMATCH`) for investigation.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `processEvent()`
- **Amount validation:** Requires `amountKobo` to be a positive integer string and compares its `BigInt` value against the stored payment amount.
- **Currency validation:** Requires the webhook currency to match the payment's stored currency.
- **Failure handling:** Mismatched amounts and currencies are rejected with HTTP 400 before any financial transaction is executed.

**Verification:**

- Incorrect amount: HTTP 400 — `Webhook amount does not match the payment amount`.
- Incorrect currency: HTTP 400 — `Webhook currency does not match the payment currency`.

## Issues that corrupt state under failure or concurrency

### 6. Related writes are not atomic

**Junior's code:** Two separate `await db.query(...)` calls: one for the status, one for the balance.

**What:** There is no database transaction around them.

**Why it matters:** If the server crashes between the two statements, the payment says completed but the recipient was never credited, or the reverse. Nothing will repair it, and the provider will not resend because we already answered 200.

**Fix:** Do the status change, ledger postings, and invoice update inside one database transaction (`Prisma $transaction` in my implementation), so they all commit or none do. The transaction protects against partial commits. It does not by itself stop two requests making the same decision, which is issue 7.

**Implementation in InvoiceFlow:**

- **Files:** `src/webhooks/webhooks.service.ts`, `src/ledger/ledger.service.ts`
- **Webhook transaction:** `processEvent()` wraps the financial processing operations in a Prisma `$transaction`.
- **Ledger integration:** `LedgerService.createTransactionInTransaction()` accepts the existing transaction client, ensuring ledger entries participate in the same database transaction.
- **Payment update:** Settlement or reversal ledger entries and the corresponding payment status change are committed together.
- **Invoice update:** Invoice paid-total recalculation, invoice status changes, and invoice status-history creation also execute within the same transaction.
- **Rollback protection:** If any operation inside the transaction fails, the financial changes are rolled back.

**Remaining limitation:**

The webhook event's final outcome (`PROCESSED`, `IGNORED`, or `FAILED`) is updated separately from the financial transaction. Consequently, the financial state is atomic, but the webhook audit outcome is not committed atomically with it.

### 7. Race condition between the read and the write

**Junior's code:** `SELECT * FROM transactions WHERE provider_reference = $1`, then writes later, with no lock.

**What:** Two copies of the same webhook can run at once. Both read `processing`, both proceed.

**Why it matters:** Both credit the recipient. Provider retries often fire close together, so this is realistic, not theoretical.

**Fix:** The conditional update in issue 4 makes only one request win. Where I need to read before deciding, use `SELECT ... FOR UPDATE` inside the transaction, so a second request waits and then sees the changed status. Unique constraints are the backstop.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Event uniqueness:** `WebhookEvent.providerEventId` has a unique database constraint, preventing duplicate event records.
- **Concurrent creation:** `createOrFindEvent()` handles Prisma `P2002` unique-constraint conflicts by retrieving the existing event.
- **Conditional claiming:** Failed and stale events are reclaimed using conditional `updateMany()` operations. The affected-row count determines whether the claim succeeded.
- **Stale recovery:** Events left in `RECEIVED` for more than five minutes can be reclaimed.
- **Payment protection:** `processEvent()` locks the payment row using `SELECT ... FOR UPDATE` and runs financial processing at `Serializable` isolation.
- **State protection:** Only payments still in `PROCESSING` can be settled or reversed.

**Verification:**

- Sent two simultaneous requests with the same provider event ID and identical payload.
- One request returned HTTP 200 and successfully settled the payment.
- The other returned HTTP 200 with `duplicate: true`.
- The payment transitioned to `COMPLETED`.
- The duplicate request was acknowledged without initiating another settlement.

**Database verification:**

- Payment status: `COMPLETED`.
- Original payment debit: one `PAYMENT_DEBIT` transaction.
- Settlement: exactly one `PAYMENT_SETTLEMENT` transaction.
- No duplicate settlement ledger transaction was created.
- The database state confirms that concurrent duplicate delivery did not cause duplicate financial processing.

### 8. Balances are edited directly, with no ledger

**Junior's code:** `UPDATE accounts SET balance = balance + $1 ...`

**What:** The balance is treated as a number to adjust. No entries, no counter-entries, no history.

**Why it matters:** If balances ever disagree with reality, there is no way to explain why, and a refund edited into a balance is indistinguishable from a bug. Money can appear or disappear with no trace.

**Fix:** Every movement is a set of balanced ledger entries whose total is zero, with a unique business reference. For example:

| Event | Entries |
|---|---|
| Customer starts a ₦500,000 payment | Customer: −₦500,000; Clearing: +₦500,000 |
| Provider confirms success | Clearing: −₦500,000; Recipient: +₦500,000 |
| Provider reports failure | Clearing: −₦500,000; Customer: +₦500,000 (compensating) |

Original entries are never edited or deleted. A reversal is new compensating entries, so history stays traceable. I enforce that each posting balances in the service logic. A database check on a single row cannot verify that several rows sum to zero, so in production I would add a deferred constraint trigger for stronger protection.

**Implementation in InvoiceFlow:**

- **Files:** `src/webhooks/webhooks.service.ts`, `src/ledger/ledger.service.ts`
- **Ledger integration:** Webhook settlement and reversal operations use `LedgerService.createTransactionInTransaction()`.
- **Settlement:** Debits the system clearing account and credits the recipient's business wallet.
- **Reversal:** Debits the system clearing account and credits the original payer's wallet.
- **Balance validation:** Ledger entries must contain at least two non-zero entries and balance to zero independently for each currency.
- **Account validation:** Referenced accounts must exist, be active, and match the entry currency.
- **Insufficient funds:** Wallet debits use conditional updates to prevent balances from becoming negative.
- **Atomicity:** Account balance updates and ledger transaction creation participate in the same database transaction.

## Issues that weaken audit and operations

### 9. The raw webhook is not stored before processing

**What:** Nothing is persisted about what the provider sent.

**Why it matters:** If processing fails, there is no evidence of what the provider claimed. In a dispute or reconciliation, "they say they sent X" is not something we can check.

**Fix:** After the signature is verified, persist the event (event ID, reference, raw payload, status `RECEIVED`) in its own commit before the processing transaction. If processing then fails and rolls back, the record survives for investigation and retry. This costs an extra state to manage and eventually a worker to find events that were received but never applied.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Persistence:** `createOrFindEvent()` stores the original request body in `WebhookEvent.rawBody`.
- **Integrity:** A SHA-256 hash of the original raw body is stored in `WebhookEvent.bodyHash`.
- **Audit metadata:** The event record also stores the provider event ID, payment reference, signature, outcome, attempt count, received timestamp, and processed timestamp.

**Verification:**

- Queried the database using provider event ID `f66a81dd-991f-4097-8da2-17d649d47990`.
- Confirmed that the original JSON payload was persisted.
- Confirmed that the SHA-256 body hash was persisted.
- Confirmed outcome `PROCESSED` and attempt count `1`.

### 10. Unknown references return 404

**Junior's code:**

```typescript
return res.status(404).send('Transaction not found');
```

**What:** A reference we cannot find is answered with an error.

**Why it matters:** Providers treat non-2xx as failed delivery and retry, sometimes for days, even though retrying will never make the reference exist. A 404 also tells a caller which references are valid.

**Fix:** After signature verification and durable recording, mark the event `UNMATCHED`, alert on it, and return 200. 200 acknowledges receipt; it does not claim the payment succeeded. I would not return 200 if recording the event itself failed. That is a genuine failure and should be a 5xx so the provider retries.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `processEvent()`
- **Behaviour:** If the provider reference does not match an existing payment, the event is marked as ignored rather than treated as a failed webhook.
- **Response:** Returns HTTP 200 with `received: true`, `ignored: true`, and an explanatory message.
- **Rationale:** Unknown references are acknowledged so the provider does not repeatedly retry an event that cannot be matched to a payment.

**Verification:**

- Sent a validly signed webhook containing an unknown payment reference.
- API returned HTTP 200 with `ignored: true`.

### 11. No input validation, and money handled loosely

**What:** Nothing checks that reference, status, and amount exist and make sense.

**Why it matters:** A negative amount in `balance + $1` subtracts from the recipient. Floating-point arithmetic on money produces rounding errors.

**Fix:** Validate the payload shape (for example with a schema validator) and reject malformed input with 400. Store money as integer minor units (kobo/cents), or a decimal type, never floats. Where a database `BIGINT` can exceed what a JavaScript number holds safely, use `BigInt` or a decimal library.

**Implementation in InvoiceFlow:**

- **Files:** `src/webhooks/webhooks.controller.ts`, `src/webhooks/webhooks.service.ts`, `src/payments/dto/create-payment.dto.ts`, `src/main.ts`
- **Webhook structure:** The controller rejects invalid JSON, while `handleWebhook()` validates that `eventId`, `type`, and `reference` are non-empty strings.
- **Amount validation:** Webhook amounts must be positive integer strings. The service uses `BigInt` to compare the supplied amount against the stored payment amount.
- **Currency validation:** The supplied currency must match the payment's stored currency.
- **Payment DTO:** `CreatePaymentDto` validates monetary amounts using a positive whole-number regular expression.
- **API validation:** The global `ValidationPipe` enables whitelist enforcement, rejection of non-whitelisted properties, and transformation.
- **Money representation:** Monetary values are represented as integer kobo using JavaScript `BigInt` and database `BigInt` fields, avoiding floating-point arithmetic in payment processing.

**Remaining limitation:**

The webhook amount validation does not currently impose an explicit maximum digit length or business-specific maximum amount. This is an input-hardening improvement to consider.

### 12. No error handling, and the response ignores what actually happened

**Junior's code:** No `try/catch`; the handler always ends with `res.status(200).send('OK')`.

**What:** A thrown error inside an async handler can hang the request or crash the process. A failure after the first write leaves half-applied state.

**Why it matters:** The provider treats 200 as "stop retrying." Answering 200 when processing actually failed means the event is lost for good. A real processing failure should return 5xx so the provider retries, which is only safe because the handler is idempotent (issues 3 and 4).

**Fix:** Wrap processing in the transaction with proper rollback; return 2xx only when the event is durably recorded and either applied, ignored, or marked unmatched; return 5xx for real failures, and keep a processing status and last error for retries. Permanent validation failures (like an amount mismatch) are investigated, not retried forever.

**Implementation in InvoiceFlow:**

- **Files:** `src/webhooks/webhooks.service.ts`, `src/webhooks/webhooks.controller.ts`
- **Success handling:** Successfully processed events are marked `PROCESSED`, while unsupported or unmatched events are marked `IGNORED`.
- **Failure handling:** Processing exceptions trigger an update setting the event outcome to `FAILED`, with the error message stored in `lastError`.
- **HTTP responses:** The original exception is rethrown so NestJS can return the appropriate HTTP error response.
- **Duplicate handling:** Previously processed or ignored events receive an explicit duplicate acknowledgement.
- **Retry support:** Failed events can be reclaimed for another processing attempt.

**Remaining limitation:**

The webhook outcome update is separate from the financial transaction. If recording the failure itself encounters a database error, the original processing exception may be obscured.

### 13. Unknown statuses fall through silently

**What:** Any status other than completed or failed (for example `processing`, `reversed`) matches neither branch and still returns 200 as if handled.

**Why it matters:** A legitimate event we do not understand is dropped with no trace, and the provider believes we dealt with it.

**Fix:** Handle each expected status explicitly. For anything else, record the event as `IGNORED` or flag it, and log it.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `processEvent()`
- **Status handling:** The service explicitly recognises `payment.completed` and `payment.failed`.
- **Unsupported statuses:** Any other event type is acknowledged as ignored rather than falling through to financial processing.
- **Response:** Returns HTTP 200 with `received: true`, `ignored: true`, and an explanatory message.

**Verification:**

- Sent a validly signed `payment.refunded` event.
- API returned HTTP 200.
- Response contained `ignored: true`.
- Message: `Unsupported provider event acknowledged`.

### 14. The invoice is never updated

**What:** The handler changes the transaction and balances but never touches the invoice.

**Why it matters:** The invoice stays `ISSUED` after being paid, so the business sees a settled invoice as unpaid (and may chase or pay twice).

**Fix:** In the same transaction, recompute the invoice's status from confirmed, settled payments, not from the webhook's say-so: partial settlement gives `PARTIALLY_PAID`, full settlement gives `PAID`. Failed payments add nothing; reversals reduce the settled total. For overpayment, I would record the excess as unapplied funds or a credit instead of silently calling it paid.

**Implementation in InvoiceFlow:**

- **File:** `src/webhooks/webhooks.service.ts`
- **Function:** `processEvent()`
- **Paid amount calculation:** Aggregates completed payments associated with the invoice and calculates the total paid amount.
- **Status calculation:**
  - `PAID` when the total paid amount is greater than or equal to the invoice total.
  - `PARTIALLY_PAID` when some payment has been received but the invoice is not fully paid.
  - `ISSUED` when no completed payment remains.
- **Status persistence:** Updates the invoice status when it changes.
- **Audit history:** Creates an `InvoiceStatusHistory` record containing the previous status, new status, reason, and `SYSTEM_WEBHOOK` as the actor.
- **Atomicity:** Invoice updates and status-history creation execute inside the same transaction as payment settlement or reversal.

**Database verification:**

- Payment status: `COMPLETED`.
- Payment amount: 1,000,000 kobo.
- Invoice: `INV-CONCURRENCY-FINAL-001`.
- Invoice total: 10,000,000 kobo.
- Invoice status: `PARTIALLY_PAID`.
- Confirmed status transition: `ISSUED` → `PARTIALLY_PAID`.
- Confirmed an `InvoiceStatusHistory` record with reason `Provider confirmed successful payment` and actor `SYSTEM_WEBHOOK`.
- The database state confirms that successful webhook settlement updates the associated invoice and records its status transition.

### 15. Smaller points

- `SELECT *` reads more than needed; select only required columns.
- `rows[0]` assumes `provider_reference` is unique; it needs a unique constraint.
- No replay protection; a signed timestamp rejected when too old would help.
- Only `completed_at` is recorded; failure time and reason should be recorded too.
- Everything runs synchronously inside the request. A persist-then-acknowledge-then-process design, driven by a queue, scales better (see the trade-offs below).

**Implementation in InvoiceFlow:**

- **Schema:** `prisma/schema.prisma`
- **Unique provider event IDs:** `WebhookEvent.providerEventId` is required and uniquely constrained.
- **Unique payment references:** `Payment.providerReference` has a unique constraint.
- **Duplicate and payload-reuse protection:** Provider event IDs are deduplicated, and payload hashes detect reuse of an event ID with different content.
- **Payment state protection:** Payment state-transition checks prevent repeated settlement or reversal.
- **Audit information:** Webhook events retain the original raw body, signature, SHA-256 body hash, outcome, attempt count, received timestamp, processed timestamp, and latest error.
- **Indexes:** Database indexes support lookups by payment reference and receipt time, event outcome and receipt time, and provider and body hash.

**Remaining limitations:**

- The payment lookup uses Prisma `findUnique()` against the unique provider reference, but it does not explicitly project only the required fields. Explicit field selection remains a query-efficiency improvement.
- Signature verification does not enforce a timestamp-based freshness window. Replay protection relies on event ID uniqueness, payload-hash comparison, and payment state-transition checks.
- There is no dedicated `failedAt` timestamp; failure details are represented by the event outcome and `lastError`.
- Webhook processing is synchronous rather than delegated to a background job queue.

## Priorities

If I could fix only three things first: **(1) real signature verification, (2) idempotency with state-transition checks, (3) atomic, ledger-based postings.** The first stops forged money, the second stops duplicated or contradictory money, and the third makes sure whatever does happen is complete and explainable.

## Trade-offs, and what I would do with more time

Only list here what is not built; anything built belongs above with a code reference.

- A background worker with backoff to retry received-but-unapplied events, plus monitoring on unmatched and mismatched events.
- A deferred database constraint to guarantee balanced ledger postings.
- For `POST /payments`, a transactional outbox so provider submission never happens while holding a database transaction open: save the payment, ledger entries, FX quote, and an outbox message together, and let a worker submit and retry. This avoids long-held locks on slow external calls and avoids a crash leaving a payment stuck.
- Explicit field projection in webhook payment lookups, to retrieve only the columns required for processing.
- Timestamp-based webhook signature freshness validation, if supported by the provider's signing scheme.
- A dedicated failure timestamp such as `failedAt` for webhook audit records.

The cost of separating event storage from processing is one more state to manage and a recovery path. I accept that because losing a delivered event is worse than the extra complexity.
