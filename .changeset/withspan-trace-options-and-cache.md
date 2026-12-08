---
"effect": patch
---

Honor `captureStackTrace` in data-last `Effect.withSpan(name, options)`. Reuse the fiber context cache across traced `Effect.withSpan` and `Effect.fn` calls instead of rebuilding it on each span.
