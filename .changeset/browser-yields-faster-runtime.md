---
"effect": patch
---

In browsers without `setImmediate`, fibers now yield through `scheduler.postTask` when it is available, avoiding the 4ms clamp on nested `setTimeout` calls. Forks, waits, `onExit` finalizers, `Queue.offer`, `Queue.take` and `Pool` lease returns take fewer fiber steps, so returned leases are available sooner and automatic yields can land at different points.
