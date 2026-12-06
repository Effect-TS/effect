---
"effect": patch
"@effect/platform-node": patch
---

Add a `raw` option to `HttpServerResponse.fromWeb` that hands the original `ReadableStream` to the runtime instead of converting it through an Effect stream.
