---
"effect": patch
---

`Html.style()` now omits properties whose names contain unescaped ASCII whitespace or punctuation such as `:` or `;`, so a single key can no longer add extra declarations.
