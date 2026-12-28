---
"@effect/platform-node": patch
---

Allow `NodeWorkerRunner` to finish shutdown on Deno when the parent port lacks a `close` method.
