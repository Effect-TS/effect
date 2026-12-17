---
"effect": patch
---

Add a `handlers` option to `RpcServer.layerHttp` so handlers that read `HttpServerRequest` can be served with `HttpRouter.serve` or `HttpRouter.toWebHandler`.
