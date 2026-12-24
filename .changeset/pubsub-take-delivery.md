---
"effect": patch
---

Fix `PubSub` takes losing messages when interrupted just after removing them, and let a waiting `PubSub.takeBetween` fill its batch up to `max`.
