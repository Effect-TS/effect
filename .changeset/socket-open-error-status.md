---
"effect": patch
"@effect/platform-node": patch
---

Report the HTTP status of a rejected WebSocket upgrade as `SocketOpenError.status` when using `NodeWS.layerWebSocketConstructor`. Other WebSocket implementations do not expose the status.
