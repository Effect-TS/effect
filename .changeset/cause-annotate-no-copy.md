---
"effect": patch
---

Reduce allocation when a failure passes through exit handlers inside a traced call such as `Effect.fn`. `Cause.annotate` and the runtime no longer call a reason's own `annotate` method, so overriding it is not supported.
