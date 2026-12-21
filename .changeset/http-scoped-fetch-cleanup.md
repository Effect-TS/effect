---
"effect": patch
---

When using the default `globalThis.fetch`, `HttpClient.withScope` skips aborting requests without a body once Effect fully reads the response body.
