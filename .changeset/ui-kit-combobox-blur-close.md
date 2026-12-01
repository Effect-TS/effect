---
"effect": patch
---

`Combobox` and `Autocomplete` in `effect/ui/kit` now emit `RequestedClose` with reason `"focus-out"` when focus leaves the widget without landing on another focusable element (such as `blur()` or tabbing past the last control on the page).
