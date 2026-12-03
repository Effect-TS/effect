---
"effect": patch
---

Fail SQL statements and nested transactions inside `withTransaction` once the database has ended the transaction itself, such as after a SQLite `ON CONFLICT ROLLBACK`, instead of autocommitting them.
