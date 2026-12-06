---
"effect": patch
---

Fix `SqlResolver.grouped` so valid requests receive their results when another request in the batch fails schema encoding.
