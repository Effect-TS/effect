---
"effect": minor
"@effect/opentelemetry": patch
"@effect/platform-cloudflare": patch
"@effect/sql-pg": patch
---

Add `Tracer.SkipFilteredSpans`. When enabled, a span filtered by `Tracer.MinimumTraceLevel` below another span is skipped, so nested spans, log correlation, span links and outgoing HTTP, RPC and workflow trace context use its nearest ancestor instead of becoming unsampled. Propagation-disabled spans are now also skipped when passed as an explicit `parent`, by `HttpTraceContext.toHeaders` (which returns empty headers when no ancestor propagates), when an RPC call creates no client span, by the Cloudflare tracer's active span, and by PostgreSQL connection timing, and OpenTelemetry logs correlate with the nearest propagating ancestor.
