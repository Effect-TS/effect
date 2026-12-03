---
"effect": patch
---

Speed up `effect/ui` re-renders that keep most of a freshly built list, such as the first selection, swap or removal among `h.lazy` rows, and build new DOM nodes, write their attributes and insert them with less work.
