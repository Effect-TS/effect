---
"effect": patch
---

Reduce allocation when a failure passes through exit handlers inside a traced call such as `Effect.fn`.
