---
"effect": patch
---

Fix reads and writes inside `Atom.batch` ignoring earlier updates in the batch that reach an atom through another derived atom.
