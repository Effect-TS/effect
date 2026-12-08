---
"effect": patch
---

Closing a parallel `Scope` no longer forks fibers for empty child scopes or finalizers that return an immediate `Exit`.
