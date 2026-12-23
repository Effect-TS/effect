---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch.
