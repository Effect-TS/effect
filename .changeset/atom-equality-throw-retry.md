---
"effect": patch
---

Fix atoms built with `Atom.withEquality` returning a stale value after their equality function throws; the next read now retries.
