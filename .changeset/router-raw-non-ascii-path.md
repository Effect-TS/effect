---
"effect": patch
---

Fix `HttpRouter` and `FindMyWay` not matching a route when the request path contains an unencoded upper-case non-ASCII letter, such as `/É`.
