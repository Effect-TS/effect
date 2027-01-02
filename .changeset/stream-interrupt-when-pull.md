---
"effect": patch
---

Fix `interruptWhen` and the halt strategies of `merge` in `Stream` and `Channel` leaving a pull in progress running while the consumer is busy, which could take and lose one more element.
