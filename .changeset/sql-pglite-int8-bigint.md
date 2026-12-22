---
"@effect/sql-pglite": minor
---

`PgliteClient` now decodes every `int8` value as `bigint`, matching `@effect/sql-pg`, instead of returning `number` for safe integers.

This includes `count(*)` results and `int8[]` elements. Convert them with `Number(value)`, cast to `int4` in the query, or restore the previous decoding with a custom parser:

```ts
import { PgliteClient } from "@effect/sql-pglite"
import { types } from "@electric-sql/pglite"

PgliteClient.layer({
  parsers: { [types.INT8]: types.parsers[types.INT8] }
})
```

Clients created from an existing `liveClient` keep that client's parsers.
