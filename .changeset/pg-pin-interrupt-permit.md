---
"@effect/sql-pg": patch
---

Fix interrupted `PgConnection.pin`, `PgClient` reservations and transactions leaving a pooled connection permanently unavailable.
