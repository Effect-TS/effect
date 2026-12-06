---
"effect": patch
---

`Schema.StructWithRest` now throws `Duplicate identifier` when combining numeric and string keys that name the same property, such as `1` and `"1"`. `Schema.Record` deduplicates these literal keys.
