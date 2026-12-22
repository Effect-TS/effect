---
"effect": patch
---

Fix `HashRing.get` and `HashRing.getShards` skipping low-weight nodes on rings with a small `baseWeight`.
