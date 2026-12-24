---
"@effect/platform-node-shared": patch
---

Fix `NodeSocketServer` leaving connections open, and hanging on shutdown, when a handler ends without acquiring `socket.reader`.
