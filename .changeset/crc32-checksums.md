---
"effect": patch
"@effect/ai-amazon-bedrock": patch
---

Add `Crc32` (IEEE) and `Crc32c` (Castagnoli) checksum modules to `effect/encoding`, each exposing `compute` and incremental `update` returning unsigned 32-bit integers. `effect/encoding/Zip` and `@effect/ai-amazon-bedrock` now use `Crc32` in place of internal copies.
