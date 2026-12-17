---
"effect": patch
---

Allow `RpcGroup.toLayer` handlers that read `HttpServerRequest` to be served with `RpcServer.layerHttp` through `HttpRouter.serve` or `HttpRouter.toWebHandler`.
