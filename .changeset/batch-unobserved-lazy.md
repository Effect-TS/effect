---
"effect": patch
---

Leave lazy atoms that nothing observes when `Atom.batch` commits stale until they are next read, as a write outside a batch does, instead of recomputing them at the commit. A stale atom that the batch has written to by the time the commit reaches it, such as an `Atom.fn` being called, is still rebuilt. An `Atom.pull` request made while the pull's stream is stale or restarting is now served by the next stream instead of being dropped, and a stale atom that gains its first `Node.subscribe` listener is rebuilt.
