---
"effect": patch
---

Fix `Pool.get` and `Pool.use` waiting forever beside a failed item when another borrower leaves before the pool grows.
