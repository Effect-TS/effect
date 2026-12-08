---
"effect": patch
"@effect/ui-devtools": patch
---

Keep apps with large Models responsive while DevTools is connected: `MessageLog.socket` now bounds its replay buffer and send backlog, encodes unchanged struct Model fields once, and writes at most about 8 MiB a second.
