---
"effect": patch
---

`MarkdownParser.parseMarkdownLenient` now replaces links and images whose URL is disallowed with their label or alt text instead of their Markdown source; `problems` still reports each URL.
