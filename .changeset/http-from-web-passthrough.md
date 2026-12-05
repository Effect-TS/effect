---
"effect": patch
---

`HttpServerResponse.toWeb` now passes the original `ReadableStream` of a `HttpServerResponse.fromWeb` response through, and cancels it when the body is omitted.
