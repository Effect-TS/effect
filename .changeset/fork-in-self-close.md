---
"effect": patch
---

Fix a fiber hanging forever when it closes a parallel parent of its scope, such as the scope of merged layers, or the `ScopedCache` that owns it, and `Effect.forkIn` and `Effect.forkScoped` with `startImmediately` interrupting a fiber that closes its own scope while it starts.
