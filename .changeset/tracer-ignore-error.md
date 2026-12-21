---
"effect": minor
"@effect/opentelemetry": patch
---

Add `Tracer.ignoreError` to keep expected typed failures from setting span error status or recording exception events, and `Tracer.causeWithoutIgnoredErrors` for custom tracers.
