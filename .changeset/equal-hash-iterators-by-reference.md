---
"effect": patch
---

Fix `Equal.equals` and `Hash.hash` throwing on generator objects and treating distinct built-in iterators as equal; both now compare and hash by reference.
