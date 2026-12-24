---
"effect": patch
---

Fix stream atoms, `Atom.pull`, `Socket.toChannel`, `Socket.toChannelString` and `Multipart.makeChannel` losing the defect of a finalizer that dies when the stream ends; they now fail with it.
