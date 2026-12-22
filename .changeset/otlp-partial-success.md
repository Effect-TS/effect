---
"effect": patch
---

Log a warning when an OTLP collector reports a partial success, with the rejected count and the collector's message. OTLP exporters now read at most 64 KiB of a collector's response.
