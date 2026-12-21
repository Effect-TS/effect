---
"@effect/sql-pglite": patch
---

Default the PostgreSQL `int8` (OID `20`) parser in `PgliteClient` to `BigInt` for parity with `@effect/sql-pg`, while preserving explicit `options.parsers` overrides.
