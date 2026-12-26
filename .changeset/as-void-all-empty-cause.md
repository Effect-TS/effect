---
"effect": patch
---

Fix `Exit.asVoidAll`, closing a scope with several finalizers, and concurrent `Stream.flatMap` succeeding when the only failure has an empty cause.
