---
"effect": patch
---

Fix atom updates outside `Atom.batch` rebuilding an observed atom with a mix of old and new values when it reaches the changed atom by several paths, and notifying a listener twice of the same value when another listener writes.
