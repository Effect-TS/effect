---
"effect": patch
---

Fix `PrometheusMetrics` writing empty metric and label names, which made Prometheus reject the whole scrape.
