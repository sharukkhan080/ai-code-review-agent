# Review plan

Adds `findOrders` (customer/status filter) and `completeOrder` (marks an order complete and emails a receipt). `findOrders` builds SQL by string interpolation and is injectable. A mail API key is hardcoded in source, and receipt failures are silently swallowed.

- Source: examples/diffs/sql-injection.diff
- Reviewer: anthropic (claude-opus-5-5)
- Files reviewed: 1
- Tokens: 1763 in, 871 out
- Approved: no

## 🔴 Critical · src/orders/repository.ts:13

**SQL injection via interpolated customer and status values** (security)

`customer` and `status` are strings spliced straight into the SQL text. Input such as `x' OR '1'='1` returns every customer's orders. Stacked or UNION payloads can read or modify other tables. The existing `findOrder` already uses parameterized queries, so this is a regression.

Suggestion: Use placeholders: `db.query('SELECT * FROM orders WHERE customer = $1 AND status = $2', [customer, status])`.

## 🟠 Major · src/orders/repository.ts:10

**Mail API key hardcoded in source** (security)

The credential is committed to the repository. Anyone with repo access can read it, and it ends up in VCS history. Rotating it also requires a code change and redeploy. Even if this value is a placeholder, the pattern invites a real key being committed here later.

Suggestion: Load it from configuration or a secret store, e.g. `process.env.MAIL_API_KEY`, and fail fast at startup if it is missing.

## 🟡 Minor · src/orders/repository.ts:26

**Receipt send failures are silently swallowed** (bug)

The empty catch discards every error from `sendReceipt`, such as a bad key, network failure or invalid customer. The order is marked complete, but the customer never gets a receipt and nothing is logged or retried, so the failure is invisible to operators.

Suggestion: At minimum log the error with the order id, e.g. `catch (e) { logger.error('receipt failed', { orderId: order.id, err: e }); }`, or enqueue the receipt for retry.


Plan written to review-plan.json. Nothing was posted.
