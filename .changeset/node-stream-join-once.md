---
"@effect/platform-node-shared": patch
---

Avoid quadratic copying in `NodeStream.toUint8Array` by joining chunks once when the stream ends, and release the chunks once reading finishes.
