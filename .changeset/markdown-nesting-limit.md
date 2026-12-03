---
"effect": patch
---

Report Markdown nested more than 100 levels deep as a `MarkdownParser.ParseError` with its line instead of overflowing the stack, and keep the excess as text in `parseMarkdownLenient`.
