---
"effect": patch
---

Fix `Stream.timeout` and `Stream.timeoutOrElse` exposing an internal defect when interrupted while the timed out source is closing.
