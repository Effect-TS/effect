---
"effect": patch
---

Speed up type checking for nested `effect/ui` views.

Pass builders directly to `View.Content`. Spreads and structural copies lose the builder prototype and are now rejected.
Use `View.toNode(content)` or check `content._tag !== undefined` where a negative `instanceof View.ElementBuilder` or `View.isElementBuilder` check previously narrowed content to a node.
