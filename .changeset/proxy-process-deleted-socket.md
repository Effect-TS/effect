---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner.layerProxyProcess` failing every later spawn with piped stdio after a temporary directory cleanup deletes its socket.
