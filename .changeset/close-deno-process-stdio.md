---
"@effect/platform-deno": patch
---

Fix `DenoChildProcessSpawner` leaking file descriptors by closing a command's unused stdio when its scope closes.
