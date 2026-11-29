---
"effect": patch
---

`Context.merge` adds a small right-hand context as overlays instead of copying the left-hand map, unless that would keep a replaced service alive, and no longer flattens the left-hand context to check whether it is empty. This avoids copying the fiber's service map in most `Effect.provideContext` and `Effect.provide(context)` calls with a few services.
