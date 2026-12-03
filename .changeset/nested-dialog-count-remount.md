---
"effect": patch
---

Fix shared state readers, such as nested `Dialog` and `Drawer` counts, losing their owner when a subtree moves under a different parent element.
