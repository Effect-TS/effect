---
"effect": patch
---

Stop `Effect.provideService` building a new `dual` wrapper on every call: the argument count is now tested directly.
