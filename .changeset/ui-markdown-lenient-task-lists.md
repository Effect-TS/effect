---
"effect": patch
---

Add `MarkdownParser.parseMarkdownLenient` to `effect/ui/html` to recover unsupported Markdown as text and return line diagnostics. Support GFM task lists through `ListItem.checked`, rendered as disabled checkboxes by the default view.
