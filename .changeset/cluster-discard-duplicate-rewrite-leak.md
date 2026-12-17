---
"effect": patch
---

Fix cluster runners retaining memory for each persisted request sent with `discard: true` that duplicates a request still in flight.
