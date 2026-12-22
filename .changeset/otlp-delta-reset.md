---
"effect": patch
---

Fix `OtlpMetrics` delta exports sending negative histogram values and dropping frequency counts when a metric is removed and recreated between exports.
