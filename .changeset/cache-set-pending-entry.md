---
"effect": patch
---

Fix `Cache.set` leaving a key whose every `Cache.get` is interrupted when a concurrent reader is interrupted before the entry has settled.
