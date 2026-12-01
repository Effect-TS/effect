---
"effect": patch
---

Add `HttpMiddleware.rateLimit` to reject HTTP requests over a `RateLimiter` quota with a 429 and send `RateLimit-*` and `Retry-After` headers. `HttpEffect.toHandled` now runs pre-response handlers on responses that middleware returns without running the app.
