---
"effect": patch
---

Pass through the original Web `ReadableStream` when converting an `HttpServerResponse.fromWeb` response back to a Web `Response` via `HttpServerResponse.toWeb`, avoiding a `ReadableStream` -> `Stream` -> `ReadableStream` round trip when the request scope has no finalizers.
