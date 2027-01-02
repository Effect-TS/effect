---
"@effect/sql-sqlite-wasm": patch
---

Fix `.stream` queries of the in-memory SQLite WASM client dying on a SQL error, which `Stream.catchTag` could not catch. They now fail with `SqlError`.
