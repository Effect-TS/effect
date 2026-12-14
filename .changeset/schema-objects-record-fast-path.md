---
"effect": patch
---

Add a synchronous fast path for `Schema.Record(Schema.String, V)`, avoid allocating parser state and `__proto__` checks on the `Objects` struct fast path, and reuse `sameExit` for constructed `Schema.Class` instances.
