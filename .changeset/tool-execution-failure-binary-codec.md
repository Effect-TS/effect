---
"effect": patch
---

Represent `Tool.ExecutionFailure` as a discriminated union on `type` (`"execution-denied"` | `"execution-interrupted"`) so `SchemaBinary.toCodec` can derive codecs for `Tool.failureResultSchema` and `Response` part schemas even when a tool's failure schema has no literal discriminant.
