---
"effect": patch
---

`SortableList` now drags with pointer events, so rows move by touch, pen or mouse. Style the dragged row with `translate: var(--sortable-drag-x) var(--sortable-drag-y)`. The new `SortableGroup` moves rows between lists, including empty ones, by pointer, keyboard or tap.
