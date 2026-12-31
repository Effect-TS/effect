---
"effect": patch
---

Return `null` from `HttpServerRequest.json` on empty request bodies in `fromWeb` (web handlers and Bun), matching `ServerRequestImpl` on Node.
