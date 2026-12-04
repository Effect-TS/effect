---
"effect": patch
---

Speed up creating, replacing, and appending `effect/ui` list rows with matching element structure and attribute names by copying DOM nodes, when a list is first built with eight or more items or an update adds rows. Rows can have different text and attribute values; forms, inputs, and custom elements are still built individually.
