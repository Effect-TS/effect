---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner` leaking file descriptors when a command's scope closes with unread output.
