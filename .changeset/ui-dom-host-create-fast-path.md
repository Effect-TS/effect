---
"effect": patch
---

Speed up `effect/ui` in the browser when it builds new elements: it reads fewer DOM properties for each new node and checks most attribute names for unsafe URLs with one comparison.
