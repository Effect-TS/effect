---
"effect": patch
---

Fix `HttpClient` sending `b3` and `traceparent` headers related to an unreported span when no `Tracer` is installed. An upstream `traceparent` is still forwarded.
