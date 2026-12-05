---
"effect": patch
---

Encode JSON-RPC `Defect` responses in `RpcSerialization` with `id: null` and error code `-32603` instead of using `-32603` as `id`.
