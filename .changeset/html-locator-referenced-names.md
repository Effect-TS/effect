---
"effect": patch
---

Fix `HtmlLocator` ignoring the names of checkboxes, radio buttons and button inputs referenced by `aria-labelledby`. A button input's `value` property now also takes precedence over its attribute in names.
