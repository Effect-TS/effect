---
"effect": patch
---

Fix initially open modal `Dialog`s inside `Component.lazy` ignoring pointer input. The lazy child's `beforeCommit` mounts now start after its nodes are placed in the document.
