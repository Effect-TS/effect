---
"effect": patch
---

`Locator.text` now matches the full trimmed element text by default and accepts regular expressions.

For substring matches, use `Locator.text("Save", { exact: false })` or `Locator.text(/Save/)`. String action targets are also exact, so use `click(Locator.text("Save", { exact: false }))` to keep matching “Save draft”.

Review negative assertions. For example, `expect(Locator.text("error")).toBeAbsent()` now passes when only “error: timeout” is present.
