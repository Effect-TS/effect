---
"effect": patch
---

Speed up type checking for nested `effect/ui` views. `View.Content` now rejects spread or structurally copied builders, and a negative `instanceof View.ElementBuilder` check no longer narrows content to a node: use `content._tag !== undefined` or `View.toNode`.
