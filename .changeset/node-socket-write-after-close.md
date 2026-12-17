---
"@effect/platform-node-shared": patch
---

Fail `NodeSocket` writes with a `SocketWriteError` when the peer has already closed the connection, instead of waiting forever for a `drain` event that never comes.
