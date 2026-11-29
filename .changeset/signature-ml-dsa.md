---
"effect": minor
---

Add ML-DSA (FIPS 204) signatures to `effect/crypto` with `Signature.mlDsa44`, `Signature.mlDsa65` and `Signature.mlDsa87`. Keys are stored as the 32-byte seed and the raw public key, and `KeyFormat` reads and writes them as SPKI and PKCS#8.
