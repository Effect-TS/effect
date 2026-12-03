---
"effect": patch
---

`Html.style()` now omits properties whose names are not valid CSS identifiers, so a single key can no longer add extra declarations.
