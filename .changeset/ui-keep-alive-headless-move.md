---
"effect": patch
---

Fix a crash in `effect/ui` when a headless component's view closure repeatedly moves a keyed `h.keepAlive` child without re-rendering the parent. The child now keeps its instance across moves.
