---
"@effect/platform-node-shared": patch
---

Fix `NodeChildProcessSpawner` signaling an unrelated process group when the exited leader's PID has already been reused. The ID can still be reused between the check and the signal.
