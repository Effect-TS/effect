---
"effect": patch
---

Fix JSON encoding and restoring of optimistically patched `effect/ui` query results whose `success` Schema transforms a field, such as `Schema.DateFromString`.
