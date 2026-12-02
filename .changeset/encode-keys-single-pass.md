---
"effect": patch
---

`Schema.encodeKeys` now parses each struct once, so nested and recursive renamed structs decode and encode in linear time. Decoding issues under a renamed key now always use the encoded key, and `errors: "all"` reports encoded and decoded failures together.
