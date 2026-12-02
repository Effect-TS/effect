---
"effect": patch
---

Improve `MixedScheduler` yield performance in Safari/WebKit by using `MessageChannel` to avoid nested-timer delays. This fallback applies to browser pages and dedicated workers with `MessageChannel` available but no `setImmediate` or `scheduler.postTask`.
