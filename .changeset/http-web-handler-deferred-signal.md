---
"effect": patch
---

Defer `request.signal` materialization in `HttpEffect.toWebHandlerWith` until an async fiber suspends or a streaming response is returned, and skip `new Headers()` allocation in `HttpServerResponse.toWeb` for headerless empty/raw responses.
