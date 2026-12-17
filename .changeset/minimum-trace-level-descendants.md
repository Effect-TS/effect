---
"effect": minor
"@effect/opentelemetry": minor
---

Add `Tracer.SkipFilteredSpans` to attach spans nested in spans filtered by `Tracer.MinimumTraceLevel`, and their outgoing HTTP and RPC trace context, to the nearest sampled ancestor. Propagation-disabled spans are now also skipped when passed as an explicit `parent` or when an RPC call creates no client span, and OpenTelemetry logs correlate with the nearest propagating ancestor.
