---
"effect": patch
---

Add `firstOffset` to `VirtualList` and `VirtualGrid` scroll events and an `offset` to `Index` and `Key` scroll targets, so a remounted list can return to the same place inside an item. Code that builds `Scrolled` values or sends `Virtualizer`'s `ScrolledViewport` must now supply `firstOffset` and `anchor` (or `null`).
