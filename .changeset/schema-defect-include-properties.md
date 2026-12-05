---
"effect": patch
---

Add an `includeProperties` option to `Schema.Defect` and `Schema.ErrorInstance` that carries an `Error`'s other own enumerable properties, such as `_tag` and the fields of a tagged error, across JSON.
