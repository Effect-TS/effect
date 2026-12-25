---
"effect": patch
---

Fix zero-capacity `Queue` takers and `Queue.peek` waiting forever beside pending offers, and stop new offers from being delivered ahead of offers that were already pending.
