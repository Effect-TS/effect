---
"effect": patch
---

Add a `handlers` option to `RpcServer.layerHttp` that accepts the same handlers as `RpcGroup.toLayer`, so handlers that read `HttpServerRequest` can be served with `HttpRouter.serve` or `HttpRouter.toWebHandler`.
