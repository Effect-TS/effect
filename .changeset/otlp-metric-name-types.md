---
"effect": patch
"@effect/opentelemetry": patch
---

Fix `OtlpMetrics` and `OtelMetrics` exports failing or mixing up data points when metrics of different types share a name.
