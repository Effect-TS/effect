---
"effect": patch
---

Track whether parsed Markdown lists are tight or loose per CommonMark 0.31.2 by exposing optional `isLoose` on `Markdown.List` and unwrapping direct paragraphs inside tight list items.
