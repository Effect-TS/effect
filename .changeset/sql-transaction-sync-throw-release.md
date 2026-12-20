---
"effect": patch
---

Fixed SQL transactions keeping their pooled connection checked out when a driver's `begin` throws instead of returning an effect.
