---
"effect": patch
---

Fix `PubSub` takes losing messages when interrupted just after removing them, let a waiting `PubSub.takeBetween` fill its batch up to `max`, and fix stack overflows when waiting takes receive many messages.
