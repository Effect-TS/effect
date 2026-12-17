---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch. A function atom written in a batch runs once, after the other updates in the batch.
