---
"effect": patch
---

Limit Markdown block and inline nesting to 100 levels in total to prevent stack overflows. `parseMarkdown` throws a line-aware `ParseError` beyond the limit; `parseMarkdownLenient` reports the line and recovers the excess syntax as text.
