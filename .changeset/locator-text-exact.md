---
"effect": patch
---

`Locator.text`, and a string target in a Scene or Play step, now match an element's trimmed text exactly, as `HtmlLocator.role` names and `HtmlLocator.label` do.

To match part of the text, add `{ exact: false }`: `Locator.text("Saved", { exact: false })`, or `click(Locator.text("Save", { exact: false }))` for a string target. `{ exact: true }` still works but is no longer needed.
