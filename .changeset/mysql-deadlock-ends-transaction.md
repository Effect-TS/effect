---
"@effect/sql-mysql2": patch
---

Fix MySQL `withTransaction` succeeding after a caught deadlock rolled back its writes, and nested deadlocks becoming defects that `Effect.retry` can't see.
