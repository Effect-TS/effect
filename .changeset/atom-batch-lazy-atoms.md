---
"effect": patch
---

Keep unobserved lazy atoms stale after `Atom.batch` until they are next read, matching updates made outside a batch. A function atom written in a batch now runs once, after the batch's other updates, instead of possibly also running before them.
