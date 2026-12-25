---
"@effect/platform-node-shared": patch
---

Fix every later spawn with piped stdio failing in `NodeChildProcessSpawner.layerProxyProcess` after a cleanup of the temporary directory deletes the proxy process's socket.
