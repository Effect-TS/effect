---
"effect": patch
---

Fix `Equal.equals` treating distinct `Headers`, `FormData`, and `URLSearchParams` as equal, and sparse array holes as `undefined`. `Headers` and `FormData` now compare by reference, and `URLSearchParams` compare by their serialized string.
