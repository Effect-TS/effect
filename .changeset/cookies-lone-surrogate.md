---
"effect": patch
---

Fix `Cookies` and `HttpServerResponse` cookie setters to fail with a `CookiesError` instead of throwing a `URIError` when a value contains an unpaired surrogate.
