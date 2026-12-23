---
"@effect/platform-node-shared": patch
---

Fail `NodeSocket` writes with a `SocketWriteError` instead of hanging when the connection has closed while the reader is still open.
