---
"effect": patch
---

Add `HttpClient.retryAfterAtMost(max)` for use with `Schedule.while` to stop `retryTransient` before sleeping when the server's `Retry-After` delay exceeds `max`.
