---
"effect": patch
---

Add `firstOffset` to the scroll events of `VirtualList` and `VirtualGrid`, and `offset` to their `Index` and `Key` scroll targets, to come back to the same place inside an item. Models or messages that spread `Scrolled`'s schema fields must now give `firstOffset` a value, and hosts that send `Virtualizer`'s `ScrolledViewport` must give `anchor`, the item at the viewport's start, or `null`.
