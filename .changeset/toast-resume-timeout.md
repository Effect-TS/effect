---
"effect": patch
---

`ToastProvider` now resumes each paused dismissal timer with the time it had left. To restart the full countdown, send `RequestedUpdate` with an explicit `timeout`.
