---
"effect": patch
"@effect/platform-node": patch
---

Reduce allocations when reading HTTP response headers and checking redacted names.

`HttpClientResponse.headers` is now converted once per response and cached, so later changes to the source `Headers` of a hand-built `Response` passed to `fromWeb` are no longer seen. `Headers.isRedactedName` no longer lower-cases names or patterns for ASCII input.
