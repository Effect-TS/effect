---
"effect": patch
---

Speed up building eight or more children and appending matching rows in `effect/ui` by copying DOM nodes with the same element structure and attribute names. Appending rows has no eight-child minimum, and copied rows can have different text and attribute values; forms, inputs, and custom elements are still built individually.
