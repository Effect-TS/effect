---
"effect": patch
---

Fix `Effect.catchFilter` ignoring the filter's failure when it re-fails, and `unwrapReason` dropping other typed errors in the cause.
