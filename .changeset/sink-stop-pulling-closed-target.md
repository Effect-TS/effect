---
"effect": patch
---

Fix `Sink.fromQueue`, `Sink.fromPubSub`, `runIntoPubSub`, `toPubSub` and `toPubSubTake` pulling their source after the target closed, and `shutdownOnEnd` dropping messages of an ended `PubSub`.
