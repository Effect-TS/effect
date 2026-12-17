---
"@effect/openapi-generator": patch
---

Generated HttpClient methods now accept binary request bodies as a `Uint8Array` `payload`, optional when the request body is optional, with a typed `contentType` option when several media types or a wildcard range are declared, and warn about request media types they cannot send. Generated `...Stream` and `...Sse` methods whose options are all optional can now be called without arguments.
