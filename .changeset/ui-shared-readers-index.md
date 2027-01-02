---
"effect": patch
---

Index shared-state readers by ancestor in `sharedRun` so placing or unplacing bound children only visits readers inside the affected subtree.
