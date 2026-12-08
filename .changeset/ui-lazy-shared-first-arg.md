---
"effect": patch
---

Cache `h.lazy` calls by full `(fn, ...args)` tuple so calls sharing a first argument reuse their cached nodes independently.
