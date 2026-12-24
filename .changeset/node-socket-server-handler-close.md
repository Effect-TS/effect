---
"@effect/platform-node-shared": patch
---

Close TCP and WebSocket connections when a `NodeSocketServer` handler ends before acquiring the socket reader, so closing the server scope no longer hangs.
