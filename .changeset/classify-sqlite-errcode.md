---
"effect": patch
"@effect/sql-sqlite-node": patch
---

Fix `SqlError.classifySqliteError` to read numeric `errcode` causes (such as `node:sqlite` errors) directly, and remove cause mutation in `@effect/sql-sqlite-node`.
