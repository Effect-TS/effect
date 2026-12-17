---
"effect": minor
---

Add a `handlers` option to `RpcServer.layerHttp` that accepts the same handlers as `RpcGroup.toLayer`, so handlers that read `HttpServerRequest` can be served with `HttpRouter.serve` or `HttpRouter.toWebHandler`.

`Parameters<typeof RpcServer.layerHttp>` now resolves to the `handlers` overload, which requires `handlers`. Code that derives the options type this way should use `Omit<Parameters<typeof RpcServer.layerHttp>[0], "group" | "handlers">` and pass the handlers layer with `Layer.provide`.
