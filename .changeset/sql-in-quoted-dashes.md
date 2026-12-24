---
"effect": patch
---

Fix an empty `sql.in([])` compiling to invalid `IN ()` when a `--` inside a quoted string, quoted identifier or block comment comes before it on the same line.
