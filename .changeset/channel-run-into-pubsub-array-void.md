---
"effect": major
---

`Channel.runIntoPubSubArray` now stops pulling the channel once the `PubSub` is ended or shut down, and returns `void` instead of the done value of the channel. Code that used the done value must read it in the channel instead, for example with `Channel.mapDoneEffect`.
