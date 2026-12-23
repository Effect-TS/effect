---
"effect": patch
---

Fix `HtmlLocator` repeating a label's text when `aria-labelledby` references both the label and its checkbox or radio button. Names now also include text inside scene slots, and labels from every place a view node is used.
