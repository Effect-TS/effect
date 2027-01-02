---
"effect": patch
---

Fix `Jwks.makeRemote` failing overlapping requests on Cloudflare Workers, and reporting `KeyNotFound` instead of the last fetch failure while cooling down.
