---
"effect": patch
---

Fix `Router.Retry` returning `"blocked"` when the same update drops the last `Router.blocked` while the Scheduler has other work queued.
