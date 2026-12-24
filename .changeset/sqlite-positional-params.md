---
"@effect/sql-sqlite-bun": patch
"@effect/sql-sqlite-node": patch
---

Fix `SqliteClient` queries binding the wrong values when the first parameter is a `Date` or another unsupported object; they now fail with `SqlError`.

Parameters are now always positional. Undocumented named parameters passed through `sql.unsafe` also fail with `SqlError`: replace `sql.unsafe("SELECT $id", [{ id: 1 }])` with `sql.unsafe("SELECT ?", [1])`.
