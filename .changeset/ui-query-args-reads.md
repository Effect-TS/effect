---
"effect": patch
---

Query `args` callbacks can now access shared values through `$.reads`. Queries follow changes to those values even when the reader's model and props stay unchanged, without requiring `onChange`.
