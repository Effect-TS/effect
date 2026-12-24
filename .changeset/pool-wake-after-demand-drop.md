---
"effect": patch
---

Fix `Pool.get` and `Pool.use` waiting forever when a replacement item failed to acquire and another borrower left before the pool grew.
