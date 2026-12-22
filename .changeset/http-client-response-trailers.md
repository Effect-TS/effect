---
"effect": patch
"@effect/platform-node": patch
---

Add `HttpClientResponse.trailers` to read the trailer fields sent after a response body with the Node `node:http` and Undici clients, and fail unfinished body reads when the request's scope closes even if the whole body has already arrived.
