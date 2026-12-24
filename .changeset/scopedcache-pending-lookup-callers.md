---
"effect": patch
---

Fix `ScopedCache` never releasing the resource of a lookup that completes while its last caller is being interrupted, and `ScopedCache.getOption` and `ScopedCache.invalidateWhen` being interrupted along with another caller of the same pending lookup.
