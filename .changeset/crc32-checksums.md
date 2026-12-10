---
"effect": minor
"@effect/ai-amazon-bedrock": patch
---

Add `Crc32` (IEEE 802.3) and `Crc32c` (Castagnoli) checksum modules to `effect/encoding`, each exposing `compute(bytes)` and incremental `update(crc, bytes)` returning unsigned 32-bit integers. Reuse `Crc32` in `effect/encoding/Zip` and `@effect/ai-amazon-bedrock`'s event stream decoder.
