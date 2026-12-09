---
"@effect/platform-node": patch
---

Fix `NodeHttpServer` hanging when a client disconnects before a `HEAD`, `Uint8Array` or `Raw` response is written.
