---
"effect": minor
"@effect/opentelemetry": patch
---

Add `Tracer.SkipFilteredSpans`. When enabled, a span filtered by `Tracer.MinimumTraceLevel` below another span is skipped, so nested spans, log correlation, span links and outgoing HTTP, RPC and workflow trace context use its nearest ancestor instead of becoming unsampled. Propagation-disabled spans are now also skipped when passed as an explicit `parent` or when an RPC call creates no client span, and OpenTelemetry logs correlate with the nearest propagating ancestor.
