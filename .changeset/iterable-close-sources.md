---
"effect": patch
---

Close source iterators in every `Iterable` function when the consumer breaks, the function finishes early, or a callback throws, so generator `finally` blocks run.
