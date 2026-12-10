---
"effect": patch
---

`Locator.text`, and a string target in a Scene or Play step, now match an element's trimmed text exactly.

To match part of the text, add `{ exact: false }`: `Locator.text("Saved", { exact: false })`, or `click(Locator.text("Save", { exact: false }))` for a string target. Check absence assertions such as `.toBeAbsent()` too: one that relied on part of the text keeps passing but no longer checks it. `{ exact: true }` still works but is no longer needed.
