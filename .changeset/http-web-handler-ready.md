---
"effect": patch
---

Add `ready: () => Promise<void>` to `HttpEffect.toWebHandlerLayer`, `HttpEffect.toWebHandlerLayerWith`, and `HttpRouter.toWebHandler` so callers can await layer initialization or observe build failures before accepting requests.
