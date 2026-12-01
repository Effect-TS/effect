---
"@effect/opentelemetry": patch
---

Honor `sampled: false` in `OtelTracer`: these spans propagate valid trace context without being recorded or exported, even with `AlwaysOnSampler`. For other spans, the OpenTelemetry SDK sampler still decides whether to sample.
