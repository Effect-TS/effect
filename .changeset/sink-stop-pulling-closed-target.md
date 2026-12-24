---
"effect": patch
---

Fix `Sink.fromQueue`, `Sink.fromPubSub`, `runIntoPubSub`, `toPubSub` and `toPubSubTake` continuing to pull their source after the target was ended or shut down.

`Channel.runIntoPubSubArray` now succeeds with `OutDone | void`, because there is no done value when the `PubSub` closes first. Code that uses the done value must handle `undefined`.

`Channel.runIntoPubSub` now completes with `void` at runtime too, instead of leaking the done value of the channel.
