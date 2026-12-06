---
"effect": patch
---

Add `UiRpc` to define Query, stream Query and Command services from `RpcGroup` RPCs, mapping client transport failures to a `UiRpcError` that serializes without URLs, bodies or causes.
