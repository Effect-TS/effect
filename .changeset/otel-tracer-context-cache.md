---
"@effect/opentelemetry": patch
---

Reduce context allocations when running effects inside an OpenTelemetry span by reusing the derived context while the active context is unchanged.
