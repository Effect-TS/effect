---
"effect": patch
---

Fix `RpcServer.layerProtocolStdio` hanging on interruption while stdout is stalled, and `Layer.launch` not exiting when stdin ends if a stdio RPC or MCP server is merged with other layers.
