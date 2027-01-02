---
"effect": patch
---

Fix `PubSub.publish` and `PubSub.publishAll` storing messages in a full sliding or bounded `PubSub` that was shut down in the meantime.
