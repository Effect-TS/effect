---
"effect": patch
---

Fix `Effect.runSync` and `Effect.runSyncExit` failing with `AsyncFiberError` when a child fiber yields.
