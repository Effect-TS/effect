---
"effect": patch
---

Fix `Queue.offer` and `Queue.offerAll` on a bounded queue delivering messages ahead of offers that were already waiting.
