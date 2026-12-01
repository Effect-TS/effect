---
"@effect/sql-pg": minor
---

When tracing is enabled, each PostgreSQL connection attempt gets a `sql.connect` client span with `error.type` on non-interrupt failures and `db.response.status_code` when the server supplies a valid SQLSTATE. Pooled attempts are root spans linked from the `db.connect` statement wait span when `SpanPropagationEnabled` is active.
