# Review plan

The change replaces crypto.randomUUID() with Math.random() for session ID generation and logs the token. That makes session IDs predictable and exposes them in logs, so this is a security regression.

- Source: examples/diffs/with-lockfile.diff
- Reviewer: anthropic (claude-opus-5-5)
- Files reviewed: 1, skipped: package-lock.json (lockfile), dist/app.min.js (generated)
- Tokens: 1356 in, 444 out
- Approved: no

## 🔴 Critical · src/session.ts:2

**Session IDs generated with non-cryptographic Math.random()** (security)

Math.random() is not a CSPRNG. In V8 its xorshift128+ state can be recovered from a few observed outputs, so an attacker who sees their own session IDs can predict other users' IDs and hijack their sessions. The result also has variable length and only about 52 bits of entropy at best, well below the 122 random bits of a UUIDv4.

Suggestion: Revert to `return crypto.randomUUID();`, or use `crypto.randomBytes(32).toString('base64url')` or `crypto.getRandomValues`.

## 🟠 Major · src/session.ts:3

**Session token written to logs** (security)

Logging the raw session ID puts a bearer credential into log files and log aggregation systems. Anyone with log access can replay it to impersonate the user.

Suggestion: Remove the console.log, or log only a non-reversible fingerprint such as a truncated hash of the token.


Plan written to review-plan.json. Nothing was posted.
