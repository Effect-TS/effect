---
"effect": patch
---

Expose the original cause of `RpcClientError` through `Error.cause` so `Cause.pretty` includes the underlying failure.
