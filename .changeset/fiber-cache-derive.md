---
"effect": patch
---

`Effect.fn` and `Effect.withSpan` calls allocate less, because the fiber cache is no longer rebuilt when only the span or stack frame changes.
