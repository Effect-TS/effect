---
"effect": patch
---

Fix `Array.sort` and the APIs built on it (`Array.sortBy`, `Chunk.sort`, `TxPriorityQueue`) to honor the supplied ordering for `undefined` elements.
