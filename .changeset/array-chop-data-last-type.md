---
"effect": patch
---

Fix the data-last `Array.chop` result type in `pipe`, which reported the input element type instead of the type returned by the chopping function.
