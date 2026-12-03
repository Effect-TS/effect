---
"@effect/sql-pg": patch
---

Suppress `PgPool`'s `sql.connect` span when an untraced checkout is in progress and no traced checkout is counted at the start of the connection attempt. Startup and background refills without pending checkouts retain the pool's tracing setting.
