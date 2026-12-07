---
"effect": patch
"@effect/platform-node": patch
---

`SocketOpenError` now carries the HTTP `status` of a rejected WebSocket upgrade when using `NodeWS.layerWebSocketConstructor`. Browsers hide the status.
