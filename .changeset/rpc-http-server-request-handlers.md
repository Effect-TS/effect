---
"effect": patch
---

Add `RpcServer.layerHandlersHttp`, a handlers layer for `RpcServer.layerHttp` whose handlers can read `HttpServerRequest`, `HttpRouter.RouteContext` and `HttpServerRequest.ParsedSearchParams` when served with `HttpRouter.serve` or `HttpRouter.toWebHandler`.
