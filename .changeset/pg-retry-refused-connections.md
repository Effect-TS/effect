---
"@effect/sql-pg": patch
---

Fix `connectRetrySchedule` not retrying when PostgreSQL is starting up, shutting down, or out of connections; these errors are now a retryable `ConnectionError`.
