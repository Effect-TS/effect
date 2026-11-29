---
"effect": patch
---

`Context.merge`, `Effect.provideContext` and `Effect.provide(context)` no longer copy a large context when adding a few new services to it.
