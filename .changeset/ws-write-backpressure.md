---
"effect": patch
---

Fix `Socket.fromWebSocket` writes with the `ws` package never waiting for a backed up transport, and RPC socket ping timeouts not firing while a write is stalled.
