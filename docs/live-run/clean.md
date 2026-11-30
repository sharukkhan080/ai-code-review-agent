# Review plan

This change replaces manual dollar formatting with `Intl.NumberFormat` and makes `formatPrice` throw on non-integer input. The formatting is generally an improvement, but it changes the output format, and the new throw can crash callers that previously worked.

- Source: examples/diffs/clean.diff
- Reviewer: anthropic (claude-opus-5-5)
- Files reviewed: 1
- Tokens: 1485 in, 882 out
- Approved: no

## 🟠 Major · src/money.ts:5

**Non-integer cents now throw instead of being rounded.** (bug)

Previously `formatPrice(1999.5)` or `formatPrice(price * 1.08)` returned a rounded string. Floating-point cent values are common when computing tax, discounts or splits. They now raise a `RangeError` from a display helper, which can crash a render path or request handler that used to work. The diff doesn't show callers being audited or updated for this stricter contract.

Suggestion: Audit callers so they round before calling. Alternatively, keep the function total, e.g. `formatter.format(Math.round(cents) / 100)`, and reserve throwing for `NaN` or non-finite values only.

## 🟡 Minor · src/money.ts:8

**Output format changes for large and negative amounts.** (bug)

`Intl` inserts grouping separators: 123456 now gives "$1,234.56" instead of "$1234.56". It also renders negatives as "-$5.00" instead of "$-5.00". Any consumer that parses this string, compares it in tests or snapshots, or writes it to CSV or exports will see different output or break, for example on the comma in a CSV.

Suggestion: Confirm no consumer depends on the old format. If needed, pass `useGrouping: false`, and add tests covering large and negative values.


Plan written to review-plan.json. Nothing was posted.
