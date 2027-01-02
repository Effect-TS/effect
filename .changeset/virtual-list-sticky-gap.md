---
"effect": patch
---

Fix `VirtualList` jumping and leaving blank space when scrolling past a `position: sticky` item. Code that reads the experimental `Virtualizer.MeasuredItem.top` must now handle `null`, which marks a sticky item.
