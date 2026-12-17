---
"@effect/openapi-generator": patch
---

Generated HttpClient methods now accept binary request bodies as a `Uint8Array` `payload`, with a `contentType` option when several media types are declared, and warn about request media types they cannot send.
