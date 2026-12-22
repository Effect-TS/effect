---
"effect": patch
---

Add `maxBufferSize` to `McpServer.layerStdio`, and reject invalid UTF-8, oversized lines and non-2.0 JSON-RPC messages without losing the messages that follow.
