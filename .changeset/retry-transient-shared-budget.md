---
"effect": patch
---

Fix `HttpClient.retryTransient` counting the retry budget separately for transient responses and transient errors in the default `errors-and-responses` mode; alternating transient responses and transport errors could multiply the number of attempts up to `(times + 1) ** 2`. `times` now bounds the total number of requests across both kinds of transient failures.
