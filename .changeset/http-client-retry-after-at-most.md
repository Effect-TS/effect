---
"effect": patch
---

Add `HttpClient.retryAfterAtMost`, a `Schedule.while` predicate that stops `retryTransient` before sleeping when `Retry-After` exceeds a limit.
