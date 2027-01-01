---
"effect": patch
---

Fix `Sse.decode`, `decodeSchema` and `decodeDataSchema` dropping events after a `retry:` line; they now fail with `Retry` only when the stream ends.
