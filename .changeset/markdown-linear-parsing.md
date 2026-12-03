---
"effect": patch
---

Parse Markdown in linear time on long words, whitespace runs, unclosed constructs and repeated autolink candidates. Link destinations nested more than 32 parentheses deep are no longer parsed as links, matching cmark.
