---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner` output sometimes staying readable after the command's scope closes. Reading it now always fails with a `PlatformError`.
