---
"effect": patch
---

Fix `catchTag`, `catchTags`, `catchIf`, `catchFilter`, `catchReason` and `catchReasons` of `Stream` and `Channel` dropping the trace, interrupts and other typed errors from the cause when the error does not match.
