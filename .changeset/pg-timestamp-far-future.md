---
"@effect/sql-pg": patch
---

Fix `timestamp` and `timestamptz` parameters being stored a few microseconds off for dates from the year 4253 on, such as `9999-12-31T23:59:59.999Z`.
