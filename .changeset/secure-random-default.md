---
"effect": minor
"@effect/platform-browser": minor
"@effect/platform-bun": minor
"@effect/platform-deno": minor
"@effect/platform-node": minor
"@effect/platform-node-shared": minor
---

`SecureRandom` from `effect/crypto` now works without a layer, drawing from the `WebCrypto` reference by default.

### Breaking changes

- `SecureRandom` is now a `Context.Reference`, so it no longer appears in requirements. Remove `SecureRandom.SecureRandom` from `Effect` and `Layer` type annotations.
- Replace the type `SecureRandom.SecureRandom["Service"]` with `SecureRandom.SecureRandom`.

Existing uses of `SecureRandom.layerWebCrypto` and the platform crypto layers keep working.
