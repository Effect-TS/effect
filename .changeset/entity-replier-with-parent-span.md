---
"effect": minor
---

Add `Replier.withParentSpan` for `Entity.toLayerQueue` handlers so work performed for a dequeued request can run under that request's RPC server span.
