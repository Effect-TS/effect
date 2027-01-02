---
"effect": patch
---

Fix `HttpRouter` missing case-insensitive routes when the request path contains unencoded upper-case non-ASCII letters, such as `/É`.
