---
"effect": patch
---

Use the reader's path to find shared-state owners when binding `reads` and handling `$.send` in `effect/ui`, avoiding a scan of every owner in the tree.
