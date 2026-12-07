---
"@effect/platform-node": patch
"@effect/platform-node-shared": patch
---

Node WebSocket servers now disconnect a peer that does not answer the close frame after 500 ms instead of 30 seconds, so half-open connections no longer hold sockets or delay shutdown.
