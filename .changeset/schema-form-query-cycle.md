---
"effect": patch
---

Fail with a path-aware `SchemaError` instead of overflowing the call stack when `Schema.fromFormData` or `Schema.fromURLSearchParams` encodes cyclic values, while still allowing shared sibling references.
