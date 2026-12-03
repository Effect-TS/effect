---
"effect": patch
---

Reject subsequent SQL statements and nested transactions inside `withTransaction` after SQLite rolls back the transaction, even if the rollback error is caught. This prevents later writes from autocommitting outside the transaction.
