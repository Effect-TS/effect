---
"effect": minor
"@effect/platform-node-shared": minor
"@effect/platform-deno": minor
---

Add `sink` to the `Digest` service to hash a stream with any algorithm.

- Custom `Digest` implementations and `Layer.mock(Digest.Digest)` mocks must now provide `sink`.
- `DenoCrypto.layerDigest` now runs on `node:crypto` instead of the `WebCrypto` reference.
