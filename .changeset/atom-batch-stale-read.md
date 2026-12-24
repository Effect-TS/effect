---
"effect": patch
---

Fix reads inside `Atom.batch` returning an old value when an earlier write in the batch reaches the atom through another derived atom.
