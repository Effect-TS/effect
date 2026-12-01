---
"effect": patch
---

Allow `Activity.retry` to take a `schedule`, whose delays use `DurableClock` so long backoffs suspend the workflow and replay deterministically.
