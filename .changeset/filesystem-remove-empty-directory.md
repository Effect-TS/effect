---
"effect": minor
"@effect/platform-node-shared": patch
"@effect/platform-deno": patch
---

Fix `FileSystem.remove` failing on empty directories on Node and Bun, and report non-empty directories with the new `DirectoryNotEmpty` `SystemError` tag.

Exhaustive handlers over `SystemErrorTag` must add a `DirectoryNotEmpty` case.
