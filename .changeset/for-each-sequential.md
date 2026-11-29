---
"effect": patch
---

Read plain arrays by index in sequential `Effect.forEach` and `Effect.all`, and start the loop inside the `suspend` that `forEach` already makes, so no iterator result is allocated per item.
