---
"effect": patch
---

Skip recording `requestIdRewrites` entries in `Runners` when a duplicate persisted request is sent with `discard: true`, preventing unbounded map growth for discarded duplicate notifications while preserving reply rewriting for non-discard duplicate callers.
