---
"effect": patch
---

Fix pointer drags in a horizontal `Sortable` or `SortableList` whose rows all share one line scrolling a vertically overflowing ancestor up or down. Such a list now scrolls only sideways, while wrapped horizontal lists and multi-list trackers keep scrolling both axes.
