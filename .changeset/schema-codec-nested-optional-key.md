---
"effect": patch
---

Fix `Schema.toCodecJson` and `Schema.toCodecStringTree` failing to encode a missing `Schema.optionalKey` field of types such as `Schema.Redacted(Schema.Number)`, and JSON Schemas listing it as required.
