---
"effect": patch
---

Fix `MarkdownParser` keeping table body rows shorter or longer than the header; short rows now gain empty cells and excess cells are dropped, as in GFM.
