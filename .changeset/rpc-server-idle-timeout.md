---
"effect": minor
---

Add an opt-in `idleTimeout` option to the `RpcServer` socket and WebSocket protocols, which closes a connection with code 1001 when no client frame, pings included, arrives within that time. `RpcServer.makeProtocolSocketServer`, `RpcServer.layerProtocolSocketServer` and `RpcServer.makeProtocolWithHttpEffectWebsocket` are now functions, so add `()` to existing uses.
