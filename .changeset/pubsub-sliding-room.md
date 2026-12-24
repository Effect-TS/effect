---
"effect": patch
---

Fix sliding `PubSub`s dropping a message that still fits when `publishAll` hands one to a waiting subscriber.
