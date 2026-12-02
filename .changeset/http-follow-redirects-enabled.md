---
"effect": patch
"@effect/platform-browser": patch
"@effect/platform-node": patch
"@effect/ui-native": patch
---

Add `HttpClient.FollowRedirectsEnabled` to disable redirects per request; transports that cannot disable redirects fail before sending. On React Native, explicitly provide a fetch implementation that supports `redirect: "manual"` through `FetchHttpClient.Fetch`.
