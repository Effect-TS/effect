---
"effect": patch
---

Fix atom updates outside `Atom.batch` rebuilding an observed atom with a mix of old and new values when it reaches the changed atom by several paths.
