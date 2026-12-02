---
"effect": patch
---

Add `HttpMiddleware.rateLimit` to enforce a `RateLimiter` quota with customizable 429 responses, quota headers, and `Retry-After` for finite delays. Fix `HttpEffect.toHandled` to run pre-response handlers when middleware returns a response without running the app.
