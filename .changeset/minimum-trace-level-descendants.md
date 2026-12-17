---
"effect": patch
---

Fix `Tracer.MinimumTraceLevel` unsampling the descendants of filtered spans: child spans and outgoing HTTP and RPC trace context now attach to the nearest sampled ancestor. To drop a whole subtree, set `sampled: false` on its root span.
