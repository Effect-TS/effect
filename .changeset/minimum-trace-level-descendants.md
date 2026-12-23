---
"effect": minor
"@effect/opentelemetry": patch
"@effect/platform-cloudflare": patch
"@effect/sql-pg": patch
---

Spans filtered by `Tracer.MinimumTraceLevel` no longer unsample their descendants, which now attach to the nearest ancestor. To drop a span with all of its descendants, create it with `sampled: false`.
