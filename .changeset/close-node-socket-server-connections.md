---
"@effect/platform-node-shared": patch
---

Fix `NodeSocketServer` leaving connections open when a handler ends without acquiring `socket.reader`, and hanging on shutdown when a peer is unresponsive. `make` and `makeTls` now accept `closeTimeout`.
