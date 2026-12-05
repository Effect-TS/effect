---
"effect": patch
---

Leave lazy atoms that nothing observes when `Atom.batch` commits stale until they are next read, as a write outside a batch does, instead of recomputing them at the commit. A stale atom that is being written, or that the batch has already written to, when the commit reaches it is still rebuilt, so a call to an `Atom.fn` still runs.
