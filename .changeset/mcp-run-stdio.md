---
"effect": patch
---

Add `McpServer.runStdio`, which completes when a stdio session ends and fails when stdout fails. `McpServer.layerStdio`, `RpcServer.makeProtocolStdio` and `RpcServer.layerProtocolStdio` now log a stdout failure to stderr and exit with code 1 instead of retrying, which could lose a response and still exit with code 0.
