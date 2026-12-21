---
"effect": patch
---

Route default logger output to `stderr` in `McpServer.layerStdio` so tool defects and error logs do not corrupt the NDJSON JSON-RPC stream on `stdout`.
