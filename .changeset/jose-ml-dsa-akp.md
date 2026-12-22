---
"effect": minor
---

Read and write ML-DSA keys as RFC 9964 `AKP` JWKs in `effect/crypto`, and support `ML-DSA-44`, `ML-DSA-65`, and `ML-DSA-87` keys, signatures, thumbprints, and JWKS selection in `effect/jose`.

- `Jwk.Algorithm`, `Jwk.AsymmetricAlgorithm`, and `Jwk.PublicKey["algorithm"]` now include the ML-DSA algorithms. Exhaustive `switch` statements or `Record`s keyed by them need entries for these algorithms.
- `Jwk.PublicJwk` and `Jwk.PrivateJwk` now have an `AKP` member whose `alg` is an ML-DSA literal. Handle `kty: "AKP"` in exhaustive matches, and narrow on `kty` before copying a key with a different `alg`.
- `Jwks.KeySet` now fails to decode a key with a `priv` member, an `AKP` key without `alg`, or an ML-DSA key with an invalid `pub`. Previously, these keys were kept and never selected.
