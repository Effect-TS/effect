---
"@effect/sql-pglite": patch
---

Fix the PGlite client hanging forever after a queued query or `withTransaction` is interrupted just as it takes the connection. Its connection permit could stay taken with no release registered, as #9962 fixed for the shared SQLite clients; it now takes it with `Semaphore.takeScoped`.
