---
"effect": patch
"@effect/sql-sqlite-do": patch
---

Fix `@effect/sql-sqlite-do` reporting constraint violations and other SQLite errors as `UnknownError` instead of reasons such as `UniqueViolation`.
