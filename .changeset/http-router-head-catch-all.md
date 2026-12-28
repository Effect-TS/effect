---
"effect": patch
---

Fix `HttpRouter` answering `HEAD` requests with a `"*"` route when the path has a `GET` route.
