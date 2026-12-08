---
"effect": patch
---

Honor `captureStackTrace` in data-last `Effect.withSpan(name, options)` and preserve the fiber context cache across `Effect.withSpan` and `Effect.fn` updates.
