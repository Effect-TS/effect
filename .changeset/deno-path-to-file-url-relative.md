---
"@effect/platform-deno": patch
---

Fix `DenoPath` `toFileUrl` failing for relative paths instead of resolving them against the working directory.
