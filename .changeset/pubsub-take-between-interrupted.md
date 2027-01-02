---
"effect": patch
---

Fix `PubSub` takes losing messages when interrupted, including those collected by `takeBetween`, and `PubSub.end` overtaking messages still being delivered to waiting takes.
