---
"@effect/sql-pg": patch
---

Bind an array of numbers as the narrowest of `int4[]`, `int8[]` and `float8[]` that holds every element, so `[9, 7.5]` and `[1, 3_000_000_000]` no longer fail with "Array parameter elements must have the same inferred OID".
