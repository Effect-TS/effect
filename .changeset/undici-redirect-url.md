---
"@effect/platform-node": patch
---

Fix `NodeHttpClient` reporting the request URL as `HttpClientResponse.url` after undici followed a redirect, which also let `Jwks.makeRemote` accept a redirected key set. If you build the dispatcher with your own copy of undici, upgrade it to 8.14.1 or later.
