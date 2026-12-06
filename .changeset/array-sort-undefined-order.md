---
"effect": patch
---

Fix `Array.sort`, `Array.sortBy`, `Chunk.sort`, `Chunk.sortWith`, and `TxPriorityQueue` to honor the supplied ordering for `undefined` elements. Calling `Array.sortBy()` without orders now preserves the position of `undefined`.
