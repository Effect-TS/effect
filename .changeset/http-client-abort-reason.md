---
"effect": patch
---

Reduce the CPU cost of `HttpClient` aborting requests by creating the `AbortError` in `signal.reason` without a stack trace. Effect also no longer throws when `Error.stackTraceLimit` is made read-only after it is imported.
