---
"effect": patch
---

Add `Mount.committed` so a `beforeCommit` mount can continue after the host commit, and avoid an extra style recalculation when opening a `Dialog` containing a `ScrollArea`.
