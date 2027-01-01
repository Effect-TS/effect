---
"effect": patch
---

Accept the `server` option on `UiHttpApi.QueryService`, `UiRpc.QueryService` and `UiRpc.StreamService`, so a derived query or stream can opt out of server renders with `server: false`.
