---
"@effect/sql-pg": patch
---

PostgreSQL now infers the array type of plain string array parameters, so `uuid_column = ANY(${ids})` works without `PgTypes.array`. Where the query gives no type, such as `unnest(${ids})`, add a cast like `::text[]`.
