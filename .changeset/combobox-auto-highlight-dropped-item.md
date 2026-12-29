---
"effect": patch
---

Fix `Combobox` and `Autocomplete` with `autoHighlight` highlighting nothing when new items drop the highlighted one. `Autocomplete` with `mode: "both"` or `"inline"` also goes back to the typed text when new items drop the previewed one.
