---
"effect": patch
"@effect/platform-node-shared": patch
---

Add `McpServer.runStdio`, which completes when a stdio session ends and fails when stdout fails, and stop MCP servers that share a registry from receiving each other's progress, log and elicitation completion notifications or missing list changes. Clients of every server after the first on a registry now have negative client IDs. A stdout failure in `McpServer.layerStdio`, `RpcServer.makeProtocolStdio` or `RpcServer.layerProtocolStdio` is now logged to stderr and exits with code 1 instead of being retried, and interrupting `McpServer.layerStdio` discards responses that have not been written yet. `NodeStdio` and `NodeSink` with `endOnDone: false` now wait for their final writes and report their failures, so a replacement for `process.stdout.write` must call its callback.
