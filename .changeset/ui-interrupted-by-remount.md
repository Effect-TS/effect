---
"effect": patch
---

In development, `effect/ui` warns with `Command.InterruptedByRemount` when a view remounts the same component and key in one flush, losing Command runs or undelivered results. `TestHost.settle` and Play tests fail on this problem unless it is consumed with `expectProblem`.
