---
"effect": patch
---

Leave lazy atoms that nothing observes stale after `Atom.batch` until they are next read, as a write outside a batch does, instead of recomputing them at the batch commit. A write to an `Atom.fn` still runs it at the commit.
