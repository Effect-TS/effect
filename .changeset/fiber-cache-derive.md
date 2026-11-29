---
"effect": patch
---

Derive the fiber cache from the previous one when the context only gains a span or a stack frame, as it does on every `Effect.fn` and `Effect.withSpan` call, instead of reading every cached key again.
