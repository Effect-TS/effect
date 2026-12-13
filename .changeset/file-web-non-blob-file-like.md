---
"@effect/platform-bun": patch
"@effect/platform-deno": patch
---

Fix `HttpServerResponse.fileWeb` on Bun and Deno for `FileLike` values that are not Blobs. Their contents are now read from `stream()`, matching Node.js and the default platform.
