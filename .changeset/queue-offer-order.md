---
"effect": patch
---

Fix `Queue.offer` and `Queue.offerAll` on a bounded queue delivering a message before the ones of producers that were already waiting.
