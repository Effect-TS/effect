---
"effect": patch
---

Improve `MixedScheduler` yield performance in Safari/WebKit by using `MessageChannel` to avoid nested-timer delays. This fallback applies in browser contexts without `setImmediate` or `scheduler.postTask`.
