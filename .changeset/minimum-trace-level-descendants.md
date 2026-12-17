---
"effect": minor
"@effect/opentelemetry": patch
---

Spans filtered by `Tracer.MinimumTraceLevel` no longer unsample their descendants. They are skipped like `Tracer.DisablePropagation` spans, so nested spans, log correlation and outgoing HTTP and RPC trace context attach to the nearest ancestor. Use `sampled: false` to drop a span together with its descendants. A filtered span created with `root: true` still keeps its descendants unsampled.
