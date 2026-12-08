---
"effect": patch
---

Fix `Equal.equals` and `Hash.hash` for web types and sparse arrays. `URLSearchParams`, `Headers`, and `FormData` now compare and hash by their entries in order, `Blob` and `File` compare and hash by reference, and a sparse array hole no longer equals an explicit `undefined` element.
