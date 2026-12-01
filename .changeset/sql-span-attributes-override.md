---
"@effect/sql-clickhouse": patch
"@effect/sql-d1": patch
"@effect/sql-libsql": patch
"@effect/sql-mssql": patch
"@effect/sql-mysql2": patch
"@effect/sql-pg": patch
"@effect/sql-pglite": patch
"@effect/sql-sqlite-bun": patch
"@effect/sql-sqlite-do": patch
"@effect/sql-sqlite-node": patch
"@effect/sql-sqlite-react-native": patch
"@effect/sql-sqlite-wasm": patch
---

Let a client's `spanAttributes` override the attributes the driver derives from its connection, such as `db.namespace`, `server.address` and `server.port`. Through a pooler, proxy or a server where every database has the same name, the caller can now name the logical database its query spans report.
