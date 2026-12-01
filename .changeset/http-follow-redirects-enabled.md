---
"effect": patch
"@effect/platform-browser": patch
"@effect/platform-node": patch
"@effect/ui-native": patch
---

Add `HttpClient.FollowRedirectsEnabled`. Setting it to `false` stops a request from following redirects in `HttpClient.followRedirects`, fetch, and undici, and makes the XMLHttpRequest and React Native clients fail before sending.
