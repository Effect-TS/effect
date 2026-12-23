---
"effect": patch
---

Fix `Effect.catchTag`, `catchIf` and `catchFilter` re-failing with errors excluded from their result type, and `unwrapReason` dropping other errors in the cause.
