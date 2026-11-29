---
"@effect/sql-pg": patch
---

Allow `PgClient` to bind decoded intervals as query parameters, individually or in arrays, without a `PgTypes.interval` wrapper.
