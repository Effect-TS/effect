---
"@effect/platform-deno": patch
---

Fix `HttpServerResponse.fileWeb` on Deno sending a wrong `Content-Length` for a negative or fractional `offset` or `bytesToRead`.
