---
"effect": patch
"@effect/sql-pg": patch
---

Fix statements in a PostgreSQL transaction whose session the server ended failing with "the transaction has already ended" instead of the error that ended the session. `SqlClient.make` accepts an optional `transactionEndError` for drivers that hold that error.
