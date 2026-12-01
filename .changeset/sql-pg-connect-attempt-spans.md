---
"@effect/sql-pg": minor
---

Emit a `sql.connect` client span for each PostgreSQL connection attempt when tracing is enabled, recording low-cardinality `error.type` and `db.response.status_code` on failure. Pooled attempts emit root spans linked from the `db.connect` statement wait span when `SpanPropagationEnabled` is active.
