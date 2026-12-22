---
"@effect/platform-bun": patch
"@effect/platform-deno": patch
---

Fix `HttpServerResponse.fileWeb` on Bun and Deno to serve full and partial responses from `FileLike` objects that lack `Blob` methods.
