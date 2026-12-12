---
"effect": patch
---

Make `h.lazy` renders faster for large lists when few rows change, without rebuilding the cache on every changed row.
