---
"effect": patch
---

Reduce allocations in `Context.make`, `Context.merge`, `Effect.catchCause`, and `Effect.matchCauseEffect`. Handlers passed to `Effect.catchCause` and `Effect.matchCauseEffect` now always receive a single argument with `this === undefined` in strict mode, and `Effect.matchCauseEffect` reads `options.onSuccess` and `options.onFailure` eagerly at construction.
