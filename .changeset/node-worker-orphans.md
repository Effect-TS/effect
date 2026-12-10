---
"@effect/platform-node": patch
---

End child-process workers cleanly in `NodeWorkerRunner` when their parent disconnects, including during an in-flight reply. Fail unspawnable child-process workers immediately in `NodeWorker` instead of waiting for `Worker.CloseTimeout`.
