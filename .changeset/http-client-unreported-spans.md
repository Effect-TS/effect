---
"effect": patch
---

Fix `HttpClient` and `RpcClient` sending the IDs of unreported spans when no `Tracer` is installed; an upstream parent is forwarded unchanged.
