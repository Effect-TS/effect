---
"@effect/platform-node": patch
---

Abort the connection when a streamed response body fails after its headers are sent, instead of ending it as if the truncated body were complete.
