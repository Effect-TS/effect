---
"effect": patch
---

`Html.style()` now omits properties whose names contain ASCII characters other than letters, digits, `-` and `_`, including CSS escapes, so a key can no longer add declarations.
