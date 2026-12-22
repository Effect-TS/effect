---
"effect": patch
---

Fix `Socket.fromWebSocket` writes with the `ws` package completing before the transport takes the data, and RPC socket ping timeouts not firing while a write is stalled.
