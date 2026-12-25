---
"@effect/sql-pg": patch
---

Fix `timestamp` and `timestamptz` parameters being stored a few microseconds off for dates far from 1970, such as `9999-12-31T23:59:59.999Z`.
