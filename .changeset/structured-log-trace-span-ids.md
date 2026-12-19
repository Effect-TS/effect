---
"effect": patch
---

Include `traceId` and `spanId` in `Logger.formatStructured` (and derived JSON/console loggers) when logging inside an active tracing span that allows propagation.
