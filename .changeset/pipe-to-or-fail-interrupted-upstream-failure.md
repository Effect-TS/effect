---
"effect": patch
---

Fix `Channel.pipeToOrFail` and `Stream.run` exposing an internal defect instead of the upstream failure when interrupted during sink cleanup.
