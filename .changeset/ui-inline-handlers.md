---
"effect": patch
---

Effect UI omits HTML and SVG attributes starting with `on` in any casing, and HTML builders reject lowercase `on` prefixes in literal names.

Use `.on(event, message)` for events. For custom element attributes such as `once` or `on-tap`, set the corresponding property with `prop` or `Html.customElement`.
