---
"effect": patch
---

Fix spans created with an explicit `Tracer.DisablePropagation` parent never being exported; they now attach to the nearest propagating ancestor.
