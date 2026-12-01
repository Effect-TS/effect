---
"effect": patch
"@effect/platform-browser": patch
"@effect/platform-node": patch
"@effect/ui-native": patch
---

Add `HttpClient.FollowRedirectsEnabled`. Setting it to `false` stops a request from following redirects in `HttpClient.followRedirects`, fetch, and undici, and makes clients that cannot turn redirects off (XMLHttpRequest, React Native, and fetch on React Native unless `FetchHttpClient.Fetch` is provided) fail before sending.
