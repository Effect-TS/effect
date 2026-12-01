---
"effect": patch
---

Make `VirtualList` use its `viewport` part's scroll limit for `End()`, `atEnd` and `followEnd`, including padding and content after the list. With `scrollContainer` or page scrolling, keep the list's end as the boundary and prevent `followEnd` from pulling users back after they scroll past it.
