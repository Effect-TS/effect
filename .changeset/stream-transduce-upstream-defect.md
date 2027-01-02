---
"effect": patch
---

Fix `Stream.transduce` passing defects and interruptions of the upstream to `Sink.catchCause` as if the sink had failed. `Sink.onExit` now receives an interruption for them.
