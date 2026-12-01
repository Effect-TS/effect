---
"@effect/opentelemetry": patch
---

Honor `sampled: false` on Effect spans in `OtelTracer` so unsampled spans propagate valid trace context without being recorded or exported.
