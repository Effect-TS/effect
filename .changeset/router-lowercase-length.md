---
"effect": patch
---

Fix `HttpRouter` and `FindMyWay` not matching a route, or cutting its parameters in the wrong place, when the path contains `İ` (U+0130).
