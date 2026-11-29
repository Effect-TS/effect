---
"effect": minor
"@effect/platform-node-shared": patch
"@effect/platform-deno": patch
---

Fix `FileSystem.remove` failing on empty directories on Node and Bun, and report non-empty directories with the new `DirectoryNotEmpty` tag. Exhaustive `SystemErrorTag` handlers must add a `DirectoryNotEmpty` case.
