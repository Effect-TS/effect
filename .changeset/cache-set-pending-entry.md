---
"effect": patch
---

Fix `Cache.set` leaving a key permanently interrupted, or briefly missing from `Cache.getSuccess` and `Cache.entries`, when the scheduler yields early.
