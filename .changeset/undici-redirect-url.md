---
"@effect/platform-node": patch
---

Fix `NodeHttpClient` reporting the request URL as `HttpClientResponse.url` after undici followed a redirect. `Jwks.makeRemote` now refuses a key set that undici was redirected to, which it previously accepted by mistake.
