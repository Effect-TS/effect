---
"effect": patch
---

Add `HttpMiddleware.rateLimit` to reject HTTP requests over a `RateLimiter` quota with a 429 and send `RateLimit-*` and `Retry-After` headers.
