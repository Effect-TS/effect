---
"effect": patch
---

Return `JoseError.CryptoFailed` instead of `InvalidKey` when `Jwk.importPublic`, `Jwk.importSpki`, or `Jwks.resolve` fails with a non-`InvalidKey` crypto backend error such as `Unsupported`.
