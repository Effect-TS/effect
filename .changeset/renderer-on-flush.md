---
"effect": patch
---

Add `Renderer.onFlush` for scope-bound callbacks before renderer writes and after the following commit, so layout libraries can measure nodes before and after they move.
