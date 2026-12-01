---
"@effect/sql-pg": patch
---

Retire PostgreSQL sessions after an unconfirmed cancellation so held checkouts and queued statements fail before writing to the socket.
