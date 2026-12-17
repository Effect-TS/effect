---
"effect": patch
---

`KeyValueStore.toSchemaStore` now supports a data-last form, so a store can be adapted with `pipe(store, KeyValueStore.toSchemaStore(schema))`.
