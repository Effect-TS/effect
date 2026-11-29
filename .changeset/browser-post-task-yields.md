---
"effect": patch
---

Fibers that yield in browsers now use `scheduler.postTask` when available, which avoids the 4ms clamp on nested `setTimeout` calls.
