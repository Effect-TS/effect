---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner` signaling an unrelated process group after a detached child's group has disappeared and its ID is reused.
