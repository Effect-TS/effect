---
"effect": patch
---

Prevent drags from controls or `data-swipe-ignore` elements inside open shadow roots from starting swipes in `Toast`, `Swipe` and mouse-driven `Drawer` gestures. `Drawer` touch gestures still allow drags from controls, but now respect `data-swipe-ignore`, scroll containers and text selection in fields inside open shadow roots.
