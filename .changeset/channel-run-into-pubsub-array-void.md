---
"effect": patch
---

Fix `Channel.runIntoPubSubArray` pulling forever after its `PubSub` is ended or shut down. It now returns `void` instead of the done value of the channel. Code that used the done value must read it in the channel instead, for example with `Channel.mapDoneEffect`.
