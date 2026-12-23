---
"effect": patch
---

Fix `HttpClient.retryTransient` exceeding `times` or its schedule when transient responses and errors alternate.
