---
"@effect/sql-mysql2": patch
---

Fix MySQL streams waiting forever when their connection is lost, and report refused, lost, and closed connections as `ConnectionError` instead of `UnknownError`.
