---
"effect": patch
---

Close the source iterator when iteration over `Iterable.filter` stops early, so generator `finally` blocks run.
