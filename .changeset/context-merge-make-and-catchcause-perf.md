---
"effect": patch
---

Avoid intermediate array and map allocations in `Context.make` and single-service `Context.merge`, and dispatch `Effect.catchCause` / `Effect.matchCauseEffect` handlers via prototype continuations instead of reading `Function.prototype.length`.
