---
"effect": patch
---

Make `Schema.fromFormData` and `Schema.fromURLSearchParams` report encoding exceptions, including cyclic values, as `SchemaError`s instead of defects.
