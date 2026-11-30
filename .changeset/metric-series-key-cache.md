---
"effect": patch
---

Reduce allocations when a metric is updated with several attribute sets in turn, such as alternating `Metric.withAttributes` wrappers.
