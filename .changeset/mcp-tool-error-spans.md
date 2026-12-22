---
"effect": patch
---

Fix `McpServer` ending `tools/call` spans successfully for `isError` results; they now report an error status with `error.type` set to the declared failure tag or `_OTHER`.
