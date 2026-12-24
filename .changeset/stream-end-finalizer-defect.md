---
"effect": patch
---

Fix `Atom.make`, `Atom.pull`, `Socket.toChannel` and `Multipart.makeChannel` losing the defect of a finalizer that dies when their stream ends.
