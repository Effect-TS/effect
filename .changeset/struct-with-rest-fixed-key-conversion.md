---
"effect": patch
---

Fix `Schema.StructWithRest` rejecting fixed fields whose converted value matches the rest record, such as `Schema.Date` with an `Unknown` rest in `Schema.toCodecJson`.
