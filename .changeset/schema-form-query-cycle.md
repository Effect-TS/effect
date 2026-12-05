---
"effect": patch
---

When encoding a cyclic value, `Schema.fromFormData` and `Schema.fromURLSearchParams` now fail with a `SchemaError` identifying the property or array index where the cycle closes instead of overflowing the call stack. Shared sibling references still encode successfully.
