---
"effect": patch
---

In browsers without `setImmediate` or `scheduler.postTask` (such as Safari/WebKit), `MixedScheduler` now yields through `MessageChannel` instead of `setTimeout`, avoiding the nested-timer clamp.
