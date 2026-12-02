---
"effect": patch
---

Add `Replier.withParentSpan` so `Entity.toLayerQueue` handlers can run work under a dequeued request's RPC server span.
