---
"effect": patch
---

Add `MarkdownParser.parseMarkdownLenient` to `effect/ui/html`, which keeps unsupported Markdown as text and returns line diagnostics instead of throwing, and support GFM task list items through `ListItem.checked`.
