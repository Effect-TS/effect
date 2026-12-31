---
"effect": patch
---

Fix `ScopedCache.refresh` never releasing the newly acquired resource when `timeToLive` throws.
