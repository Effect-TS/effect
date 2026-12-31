---
"effect": patch
---

Fix `HttpClientRequest.setUrlParam` and `setUrlParams` keeping the old value when it is in the query of a string URL.
