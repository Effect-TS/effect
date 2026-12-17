---
"effect": minor
---

Fix `RpcGroup.toLayer` and `toHandlers` failing with "Type instantiation is excessively deep" for groups with hundreds of RPCs.

- For a generic group `R`, `RpcGroup.HandlerServices` results are no longer assignable to `RpcGroup.HandlersServices`. Wrappers that build a layer from `toLayerHandler` calls should declare their requirements as a union of `RpcGroup.HandlerServices<R, Tag, Handler>` for each handler instead of `RpcGroup.HandlersServices<R, Handlers>`.
- Handlers for tags that are not in the group no longer add their services to `RpcGroup.HandlersServices`.
