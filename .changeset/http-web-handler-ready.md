---
"effect": patch
---

Add `ready()` to `HttpEffect.toWebHandlerLayer`, `HttpEffect.toWebHandlerLayerWith`, and `HttpRouter.toWebHandler`. Its promise resolves once the handler is installed or rejects with the build error, so callers can await initialization before accepting requests.
