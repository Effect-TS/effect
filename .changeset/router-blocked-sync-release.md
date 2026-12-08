---
"effect": patch
---

Fix `Router.Retry` returning `"blocked"` when issued in the same update that drops the last `Router.blocked` while the scheduler has other work queued.
