---
"effect": patch
---

`Html.style()` now omits properties with unescaped ASCII whitespace or punctuation other than `-` and `_` in their names, preventing keys from adding declarations. CSS escapes remain supported.
