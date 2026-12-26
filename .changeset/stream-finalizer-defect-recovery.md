---
"effect": patch
---

Fix `Stream`, `Channel` and `Sink` operators missing the defect of a finalizer that dies when the stream ends, and `Channel.pipeToOrFail` letting the other channel catch upstream failures.
