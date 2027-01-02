---
"effect": patch
---

Fix OTLP exports failing when `OTEL_EXPORTER_OTLP_HEADERS` or its per-signal variants contain whitespace around header names.
