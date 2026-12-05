---
"effect": patch
---

Fix `Cache.get` and `Cache.refresh` losing an invalidation or starting a duplicate lookup when the lookup synchronously wakes another fiber.
