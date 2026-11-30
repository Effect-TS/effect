---
"effect": patch
---

`Context.merge`, `Effect.provideContext` and `Effect.provide(context)` can avoid copying a large context when adding a few services to it.
