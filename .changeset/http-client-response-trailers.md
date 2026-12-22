---
"effect": minor
"@effect/platform-browser": patch
"@effect/platform-node": patch
"@effect/ui-native": patch
---

Add `HttpClientResponse.trailers` to read the trailer fields sent after a response body with the Node `node:http` and Undici clients, and fail unfinished body reads when the request's scope closes even if the whole body has already arrived.

Custom `HttpClientResponse` implementations must add `trailers`. Return `Effect.succeedNone` when the backend cannot expose them.
