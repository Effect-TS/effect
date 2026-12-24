---
"effect": patch
---

Fix `Stream.transduce` passing defects and interruptions of the upstream to `Sink.catchCause` and `Sink.onExit` as if the sink had failed.
