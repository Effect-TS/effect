---
"effect": patch
---

Fix `catchTag`, `catchIf`, `catchFilter`, `catchReason` and their plural variants on `Stream` and `Channel` dropping the trace and other failures from unmatched causes.
