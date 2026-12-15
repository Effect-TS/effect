---
"@effect/platform-node": patch
"@effect/platform-node-shared": patch
---

`NodeHttpServer` and `NodeSocketServer.makeWebSocket` now destroy a WebSocket peer that does not answer the close frame within 500 ms instead of 30 seconds, so half-open connections stop holding up shutdown. Override it with `closeTimeout`, under the `websocket` option on `NodeHttpServer`.
