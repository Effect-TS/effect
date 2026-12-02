---
"effect": patch
---

`Schema.encodeKeys` avoids repeated field traversal in nested and recursive structs, while retaining two-pass parsing for rewritten schemas, wrappers without a struct AST, and checks that need encoded values. With single-pass decoding, issues under renamed keys use the encoded keys, and `errors: "all"` reports encoded and decoded field failures together.
