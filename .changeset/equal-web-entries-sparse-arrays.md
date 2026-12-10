---
"effect": patch
---

`Equal.equals` now compares `URLSearchParams`, `Headers`, and `FormData` entries in order instead of treating distinct instances as equal, and distinguishes sparse array holes from explicit `undefined` elements.
