---
"effect": minor
"@effect/platform-bun": patch
"@effect/platform-deno": patch
"@effect/platform-node": patch
"@effect/platform-node-shared": patch
---

Add `FileSystem.statfs` to read the total capacity and available space of the filesystem containing a path.

Custom `FileSystem` implementations, including those passed to `FileSystem.make`, must now provide `statfs`.
