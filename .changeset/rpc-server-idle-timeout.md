---
"effect": minor
---

Add `idleTimeout` to the `RpcServer` socket and WebSocket protocols to close connections that send no frames, pings included, for the given duration.

### Breaking changes

- `RpcServer.makeProtocolSocketServer`, `RpcServer.layerProtocolSocketServer` and `RpcServer.makeProtocolWithHttpEffectWebsocket` are now functions: add `()` to existing uses, e.g. `RpcServer.layerProtocolSocketServer()`.
