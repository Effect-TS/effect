---
"effect": patch
"@effect/platform-bun": patch
"@effect/platform-deno": patch
"@effect/platform-node": patch
---

Fix `HttpServerResponse.fileWeb` sending a wrong `Content-Length` for negative, fractional or `NaN` byte ranges on Deno and the default `HttpPlatform.layer`.
