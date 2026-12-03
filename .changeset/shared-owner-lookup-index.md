---
"effect": patch
---

Look up an `effect/ui` reader's shared-state owner from the reader's own path instead of scanning every owner in the tree, so mounting many owners and sending to one stay fast.
