---
"effect": patch
---

Publish in-flight `Cache.get` and `Cache.refresh` entries before starting the lookup so concurrent invalidations are not lost and same-key callers share the lookup.
