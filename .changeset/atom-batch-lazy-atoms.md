---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch. As outside a batch, their dependents go stale too, even when the recomputed value would be equal. Function atoms such as `Atom.fn` written in a batch still run at commit when nothing observes them.
