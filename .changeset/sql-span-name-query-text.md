---
"effect": minor
"@effect/sql-pg": patch
"@effect/sql-d1": patch
---

`Statement.SpanNameGenerator` now receives `{ getQueryText }` to name SQL spans from the compiled query, and also applies to single-statement `SqlClient.batch` calls.

Code that calls a `SpanNameGenerator` directly, such as a custom driver or a generator wrapping the previous one, must now pass the options argument through:

```ts
// Before
generator(spanAttributes)
// After
generator(spanAttributes, options)
```
