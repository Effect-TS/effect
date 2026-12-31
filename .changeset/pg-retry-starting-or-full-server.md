---
"@effect/sql-pg": patch
---

Retry connections with `connectRetrySchedule` when PostgreSQL is starting up or has no connection left.
