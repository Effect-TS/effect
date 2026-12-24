---
"effect": patch
---

Fix `Stream.catchCause`, `Stream.tapCause`, and `Stream.toAsyncIterable` missing the defect of a finalizer that dies when the stream ends.
