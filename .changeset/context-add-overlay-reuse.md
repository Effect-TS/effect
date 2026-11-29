---
"effect": patch
---

`Context.add` no longer copies the whole service map when replacing a recently added service, cutting allocation in nested `Effect.provideService`, `Effect.withSpan` and `Effect.fn` calls.
