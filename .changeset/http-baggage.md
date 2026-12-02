---
"effect": patch
---

Add W3C baggage support: `HttpMiddleware.baggage` reads the request's `baggage` header into `HttpTraceContext.CurrentBaggage`, and `HttpClient.withBaggage` forwards it on outgoing requests.
