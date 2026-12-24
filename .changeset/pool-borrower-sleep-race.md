---
"effect": patch
---

Fix `Pool.get` and `Pool.use` waiting forever beside an idle item, or spinning after a failed acquisition, when several borrowers wait at once.
