---
"effect": patch
---

Add `UiRpc` to define Query, stream Query and Command services from `RpcGroup` RPCs with derived schemas. Client transport failures become `UiRpcError` values that serialize without URLs, bodies, close reasons or causes, and stream queries reconnect after a dropped connection.
