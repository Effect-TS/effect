---
"effect": patch
"@effect/sql-pg": patch
"@effect/sql-d1": patch
---

`Statement.SpanNameGenerator` now receives `{ getQueryText }` to name SQL spans from the compiled query, and also applies to single-statement `SqlClient.batch` calls.
