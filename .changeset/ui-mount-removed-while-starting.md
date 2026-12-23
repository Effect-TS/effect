---
"effect": patch
---

Fix an `AsyncFiberError` in `effect/ui` when a mount is removed by a render its own start causes, which also stopped the mounts after it from starting.
