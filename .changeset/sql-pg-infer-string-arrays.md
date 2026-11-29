---
"@effect/sql-pg": patch
---

Let PostgreSQL infer the type of plain string array parameters, so `uuid_column = ANY(${ids})` works without `PgTypes.array`.
