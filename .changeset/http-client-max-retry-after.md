---
"effect": patch
---

Add an opt-in `maxRetryAfter` option to `HttpClient.retryTransient` to stop retrying without sleeping when a valid `Retry-After` header exceeds the configured limit.
