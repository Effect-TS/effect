---
"effect": patch
---

Fix `SqlClient.withTransaction` turning typed failures into defects when the connection is lost during `ROLLBACK`, `ROLLBACK TO SAVEPOINT` or `RELEASE SAVEPOINT`.
