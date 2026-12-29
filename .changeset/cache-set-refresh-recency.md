---
"effect": patch
---

Fix `Cache.set`, `Cache.refresh`, `ScopedCache.set` and `ScopedCache.refresh` leaving the updated key at the front of the eviction order, so the most recently written or refreshed entry was evicted first at capacity.
