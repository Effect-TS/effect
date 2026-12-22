---
"@effect/platform-deno": patch
---

Fix `DenoPath` layers rejecting relative paths in `Path.toFileUrl`, which prevented SQL migrations from loading from a relative directory.
