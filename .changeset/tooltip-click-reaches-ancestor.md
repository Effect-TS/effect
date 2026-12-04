---
"effect": patch
---

Stop registering `click` and `mousedown` handlers on `Tooltip`'s trigger when `closeOnClick` is `false`, so clicks can reach a clickable ancestor.
