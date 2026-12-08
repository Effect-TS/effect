---
"effect": patch
---

Cache `h.lazy` calls by full `(fn, ...args)` arguments so repeated calls sharing a first argument reuse their cached nodes.
