---
"@effect/sql-pg": patch
---

Reject queued and subsequent queries on a PostgreSQL connection with `ConnectionError` after an unconfirmed cancellation, including queries on a held `PgPool.get` checkout. These queries fail before writing to the socket, preventing a late cancellation from interrupting another statement on that connection.
