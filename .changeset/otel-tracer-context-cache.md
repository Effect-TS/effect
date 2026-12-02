---
"@effect/opentelemetry": patch
---

Reduce the overhead of running effects inside an OpenTelemetry span by reusing the span's OpenTelemetry context between fiber steps instead of rebuilding it for every step.
