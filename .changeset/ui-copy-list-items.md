---
"effect": patch
---

Speed up creating, replacing, and appending `effect/ui` list rows with matching element structure and attribute names by copying DOM nodes, in lists of eight or more items. Rows can have different text and attribute values; forms, inputs, and custom elements are still built individually.
