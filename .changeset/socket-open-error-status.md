---
"effect": patch
"@effect/platform-node": patch
---

Report the HTTP status of a rejected WebSocket upgrade as `SocketOpenError.status`. `NodeWS.layerWebSocketConstructor` reports it; browsers hide it.
