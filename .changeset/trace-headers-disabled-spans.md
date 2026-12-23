---
"effect": patch
---

Fix `HttpTraceContext.toHeaders` sending invalid `noop` IDs for `Tracer.DisablePropagation` spans; it now uses the nearest propagating ancestor, or returns no headers.
