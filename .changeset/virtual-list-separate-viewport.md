---
"effect": patch
---

`VirtualList` now throws when `viewport` and `list` are the same element, which rendered nearly every row, and `viewport` only takes a `<div>`; put `viewport` on a `<div>` around `list`.
