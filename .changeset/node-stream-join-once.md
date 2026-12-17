---
"@effect/platform-node-shared": patch
---

`NodeStream.toUint8Array` collects the chunks and joins them once at the end, instead of copying the whole body again for every chunk.
