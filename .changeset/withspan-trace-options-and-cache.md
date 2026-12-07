---
"effect": patch
---

Honor `captureStackTrace` in data-last `Effect.withSpan(name, options)` and derive the fiber context cache directly across `withSpan` and `Effect.fn` updates.
