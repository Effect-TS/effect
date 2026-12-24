---
"effect": patch
---

Fix `Effect.catchFilter` ignoring the filter's failure when it re-fails, `Effect.catchIf` and `Effect.catchTag` re-failing with later errors that match, and `unwrapReason` dropping other typed errors in the cause.
