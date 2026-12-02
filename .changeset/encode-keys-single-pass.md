---
"effect": patch
---

`Schema.encodeKeys` now parses each struct once, so nested and recursive renamed structs decode and encode in linear time, except when a check observes the encoded struct. On that single-pass path, decoding issues under a renamed key use the encoded key, and `errors: "all"` reports encoded and decoded failures together.
