---
"effect": patch
---

Fix an empty `sql.in` list compiling to `IN ()` when a `--` inside a quoted string or block comment comes before it.
