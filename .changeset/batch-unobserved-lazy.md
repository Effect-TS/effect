---
"effect": patch
---

Leave lazy atoms that nothing observes when `Atom.batch` commits stale until they are next read, as a write outside a batch does, instead of recomputing them at the commit. A stale atom that the batch writes to, such as an `Atom.fn` being called, is still rebuilt.
