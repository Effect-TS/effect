---
"effect": patch
---

Fix `Stream`, `Channel` and `Sink` operators such as `Stream.catchCause` and `Stream.toAsyncIterable` missing the defect of a finalizer that dies when the stream ends.
