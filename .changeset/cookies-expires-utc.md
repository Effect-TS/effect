---
"effect": patch
---

Fix `Cookies.fromSetCookie` reading `Expires` dates without a time zone as local time, and ignore dates that are not valid cookie dates.
