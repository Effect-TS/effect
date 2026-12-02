---
"effect": patch
---

Add opt-in W3C baggage parsing with `HttpMiddleware.baggage` and forwarding with `HttpClient.withBaggage`. `HttpClient.followRedirects` strips baggage on cross-origin redirects.
