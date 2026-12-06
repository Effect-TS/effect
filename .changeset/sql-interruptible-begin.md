---
"effect": patch
"@effect/sql-pg": patch
"@effect/sql-mysql2": patch
---

Add an opt-in `interruptibleBegin` option to `SqlClient.make` and `SqlClient.makeWithTransaction` (defaulting to `false`) so drivers that can safely cancel an interrupted `BEGIN` and retire potentially dirty connections can run top-level `BEGIN` inside `restore` without blocking `Fiber.interrupt` or `Effect.timeout`.

Enable `interruptibleBegin` in `@effect/sql-pg` (which cancels interrupted statements and retires pinned connections left active or in a transaction) and `@effect/sql-mysql2` (destroying the pooled connection on `BEGIN` interruption so it is not reused with an open transaction). Drivers that do not opt in keep `BEGIN` uninterruptible and unaffected.
