---
"effect": patch
---

Add an `onInvalidRequest` option to `RpcServer.make` and its layers, called for each request rejected before dispatch because of an unknown tag or an invalid payload, headers or id.
