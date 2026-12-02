---
"effect": patch
---

Add W3C baggage support: `HttpMiddleware.baggage` reads the request's `baggage` header into `HttpTraceContext.CurrentBaggage`, `HttpClient.withBaggage` forwards it, and `HttpClient.followRedirects` drops it on cross-origin redirects.
