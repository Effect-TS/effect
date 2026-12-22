---
"effect": patch
---

Add `maxBufferSize` to `McpServer.layerStdio`, reject invalid UTF-8, oversized lines and non-2.0 strict JSON-RPC messages without losing the messages that follow, and answer invalid JSON-RPC batch entries in the batch response.
