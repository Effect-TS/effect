---
"effect": patch
---

Add `ready` to the result of `HttpEffect.toWebHandlerLayer`, `HttpEffect.toWebHandlerLayerWith` and `HttpRouter.toWebHandler`. It resolves once the layer is built, or rejects with the build error, so a server can wait for the handler before it accepts connections.
