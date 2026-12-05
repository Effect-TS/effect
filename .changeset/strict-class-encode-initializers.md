---
"effect": patch
---

Encoding a `Schema.Class` instance with `onExcessProperty: "error"` now ignores undeclared fields, including those added by class initializers or after construction. Strict decoding still rejects excess properties.
