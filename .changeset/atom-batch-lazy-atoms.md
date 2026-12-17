---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch. Dependents of a stale unobserved atom are recomputed on read only when its new value differs, so an equal value no longer restarts them. Function atoms such as `Atom.fn` written in a batch still run at commit when nothing observes them, and the atoms they read are rebuilt with them. A value written with `setSelf` to an atom whose inputs went stale is now replaced by their next change, instead of hiding it until an input is read.
