---
"effect": patch
---

Fix `Jwks.makeRemote` reporting `KeyNotFound` instead of the last fetch failure while cooling down after a failed refetch.
