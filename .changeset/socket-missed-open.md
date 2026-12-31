---
"effect": patch
---

Fix `Socket.fromWebSocket` and `Socket.makeWebSocket` missing the open event or first messages of a WebSocket when the fiber yields before it listens.
