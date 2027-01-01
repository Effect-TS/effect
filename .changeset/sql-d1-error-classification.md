---
"@effect/sql-d1": patch
---

Fix `@effect/sql-d1` reporting constraint violations and other SQLite errors as `UnknownError` instead of reasons such as `UniqueViolation`.
