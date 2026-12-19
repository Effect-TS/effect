---
"effect": patch
---

Fix `Channel.pipeToOrFail` (and so `Stream.run`, `Stream.pipeThrough`, and `Stream.pipeThroughChannelOrFail`) leaking the encoded upstream failure as a `Die` defect when the consuming fiber is interrupted while the upstream failure is being delivered. The upstream failure is now restored in an uninterruptible region, so the final cause contains the original failure alongside the interruption.
