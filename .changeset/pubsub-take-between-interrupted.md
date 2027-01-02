---
"effect": patch
---

Fix `PubSub` takes losing messages when interrupted, including those collected by `takeBetween` before reaching its minimum.
