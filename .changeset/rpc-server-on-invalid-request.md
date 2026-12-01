---
"effect": patch
---

Add `onInvalidRequest` to `RpcServer.make` and its layer and HTTP helpers to observe requests rejected before dispatch for unknown tags or invalid payloads, headers or ids.
