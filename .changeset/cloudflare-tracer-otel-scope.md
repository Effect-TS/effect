---
"@effect/platform-cloudflare": patch
---

`CloudflareTracer` now sets the `otel.scope.name` and `otel.scope.version` attributes on recorded spans, so tools can identify them as Effect spans.
