---
"effect": patch
---

Speed up `effect/ui` lists: rows built alike are created faster, clearing a list is faster, and re-renders that keep most of a freshly built list, such as the first selection, swap or removal among `h.lazy` rows, are faster.
