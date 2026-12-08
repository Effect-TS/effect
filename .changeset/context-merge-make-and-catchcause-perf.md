---
"effect": patch
---

Reduce allocations in `Context.make`, `Context.merge`, `Effect.catchCause`, and `Effect.matchCauseEffect`:

- `Context.make` populates the underlying `Map` directly via `.set` instead of allocating an intermediate entries array.
- `Context.merge` updates overlays directly instead of building a temporary `Map`.
- `Effect.catchCause` and `Effect.matchCauseEffect` dispatch handlers via prototype continuations instead of checking `Function.prototype.length` and allocating wrapper closures. Handlers now always receive a single argument with `this === undefined` in strict mode (rather than internal primitives or `options`), and `Effect.matchCauseEffect` reads `options.onSuccess` and `options.onFailure` eagerly at construction.
