---
"effect": patch
---

Cache `Persistable.exitSchema` by the request class schemas instead of the request instance, so `serializeExit` and `deserializeExit` stop rebuilding the `Exit` schema and its JSON codec for every new request.
