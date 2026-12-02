---
"effect": patch
"@effect/platform-node": patch
---

Reduce allocations in `Headers.isRedactedName` and HTTP client response `headers`, which are now read from the source once per response.
