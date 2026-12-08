---
"effect": patch
"@effect/ui-devtools": patch
---

Keep apps with large Models responsive while DevTools is connected. `MessageLog.socket` now bounds its backlog and writes at most about 8 MiB a second, and unchanged Model fields are encoded once.
