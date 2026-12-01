---
"effect": patch
---

Add an optional `maxRetryAfter` limit to `HttpClient.retryTransient`. A valid `Retry-After` above the limit stops retries before sleeping.
