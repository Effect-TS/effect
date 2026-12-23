---
"effect": patch
---

Fix `SqlResolver.grouped`, `SqlResolver.findById`, and `SqlResolver.void` so a request that fails schema encoding keeps its `SchemaError` and no longer affects other requests in the same batch.
