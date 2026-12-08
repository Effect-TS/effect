---
"@effect/platform-node": patch
---

`NodeWorkerRunner` now ends a child process worker when its parent process is gone, so a worker no longer outlives a host that was killed or crashed.
