---
"effect": patch
---

Fix `AlreadyProcessingMessage` when a volatile RPC reuses a completed request ID on a runner with `MessageStorage`. Retrying a completed volatile RPC can run its handler again.
