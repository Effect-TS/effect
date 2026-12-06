---
"effect": patch
---

Add `strict` to the `RpcSerialization` JSON-RPC serializers for plain JSON-RPC 2.0 peers. `McpServer` now uses it, so error responses no longer include Effect causes.
