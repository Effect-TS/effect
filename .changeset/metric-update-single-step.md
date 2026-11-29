---
"effect": patch
---

Run `Metric.update`, `Metric.modify`, `Metric.value` and `Metric.remove` in a single runtime step, so each call allocates less and counts once towards the scheduler's yield budget.
