---
"effect": patch
"@effect/sql-pg": patch
---

Fix `SqlMessageStorage` on PostgreSQL keeping the row locks of a frozen runner's transactions after `shardLockExpiration`.
