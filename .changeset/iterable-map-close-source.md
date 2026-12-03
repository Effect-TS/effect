---
"effect": patch
---

Close the source iterator when iteration over `Iterable.map` stops early, so generator `finally` blocks run.
