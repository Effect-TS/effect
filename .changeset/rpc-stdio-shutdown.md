---
"effect": patch
---

Add `RpcServer.runStdio`, which completes when a stdio session ends and fails when stdout fails, and fix `RpcServer.layerProtocolStdio` hanging on interruption while stdout is stalled.
