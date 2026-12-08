---
"effect": patch
---

`Equal.equals` and `Hash.hash` now compare and hash `URLSearchParams`, `Headers`, and `FormData` by ordered entries and `Blob`/`File` by reference, instead of treating distinct instances as equal. Sparse array holes no longer equal explicit `undefined` elements.
