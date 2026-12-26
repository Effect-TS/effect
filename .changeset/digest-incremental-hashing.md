---
"effect": minor
---

Add `Digest.digestSync` and `Digest.makeHasher` to compute MD5 digests synchronously and from chunks.

`Digest.Algorithm.implementation` now creates a `Hasher` instead of hashing bytes. Replace `Digest.md5.implementation!(bytes)` with `Digest.digestSync(Digest.md5, bytes)`.
