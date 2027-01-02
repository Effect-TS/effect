---
"@effect/sql-pglite": patch
---

Fix `withTransaction` in `@effect/sql-pglite` succeeding and running `afterCommit` callbacks when PostgreSQL rolled the transaction back because of a caught statement error.
