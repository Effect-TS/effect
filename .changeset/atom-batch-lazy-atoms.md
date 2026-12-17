---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch. Function atoms such as `Atom.fn` written in a batch still run at commit when nothing observes them, and the atoms they read are rebuilt with them.
