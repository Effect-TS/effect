---
"effect": patch
---

Fix `Equal.equals` and `Hash.hash` throwing on generator objects and treating distinct iterators as equal; generators and other iterators inheriting from `Iterator.prototype` or `AsyncIterator.prototype` now compare and hash by reference.
