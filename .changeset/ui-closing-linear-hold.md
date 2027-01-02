---
"effect": patch
---

Fix quadratic time when closing many `effect/ui` components at once by amortizing pruning of held fibers in `closing.hold`.
