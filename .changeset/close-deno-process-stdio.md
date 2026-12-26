---
"@effect/platform-deno": patch
---

Fix `DenoChildProcessSpawner` leaking file descriptors when a command's scope closes with unused stdio. Reading unread output after the scope closes now fails with a `PlatformError`.
