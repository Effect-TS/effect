---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner.layerProxyProcess` leaking file descriptors when a command's scope closes with unread output.
