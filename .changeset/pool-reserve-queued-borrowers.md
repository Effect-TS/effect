---
"effect": patch
"@effect/sql-pg": patch
---

Fix `Pool.reserve` leaving queued borrowers waiting while the pool is below its maximum size, which stalled concurrent reservations on multiplexed PostgreSQL pools.
