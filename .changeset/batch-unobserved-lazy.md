---
"effect": patch
---

Leave lazy atoms that nothing observes when `Atom.batch` commits stale until they are next read, as a write outside a batch does, instead of recomputing them at the commit. An atom written in the batch, such as an `Atom.fn` being called, is still rebuilt at the commit.
