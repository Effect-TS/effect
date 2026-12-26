---
"effect": patch
---

Index cluster `EntityManager` close latches by shard ID so `interruptShard` and `hasServersUnsafe` only visit entities on the target shard instead of scanning every resident entity.
