---
"effect": patch
---

Reduce the CPU cost of `HttpClient` aborting requests, which now share one `AbortError` as their `signal.reason`.
