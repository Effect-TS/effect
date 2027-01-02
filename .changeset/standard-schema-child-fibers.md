---
"effect": patch
---

Fix `Schema.toStandardSchemaV1` returning a promise for synchronous schemas when a child fiber yields.
