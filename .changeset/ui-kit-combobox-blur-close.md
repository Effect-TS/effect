---
"effect": patch
---

`Combobox` and `Autocomplete` in `effect/ui/kit` now emit `RequestedClose` with reason `"focus-out"` when focus leaves the widget even if no other element receives focus, such as after calling `blur()`.
