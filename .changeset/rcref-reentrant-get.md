---
"effect": patch
---

Fix `RcRef.get` failing with a `TypeError` when called while `acquire` is starting, and deadlocking when `acquire` closes the scope that owns the ref.
