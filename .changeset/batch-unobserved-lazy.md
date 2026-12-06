---
"effect": patch
---

When `Atom.batch` commits, leave lazy atoms that nothing observes stale until they are next read, as a write outside a batch does, instead of recomputing them at the commit. The commit still rebuilds a stale atom that is being written when the commit reaches it, or that the batch has already written to, so a call to an `Atom.fn` still runs.
