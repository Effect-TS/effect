---
"effect": patch
---

Speed up `effect/ui` re-renders that keep most of a freshly built list, such as the first selection, swap or removal among `h.lazy` rows, and build and insert new DOM nodes with less work, including setting `class` on HTML elements through `className`.
