---
"effect": patch
---

Fix `Cookies.fromSetCookie` to parse `Expires` as a user agent does (RFC 6265): the date is always read as UTC, any time zone in it is ignored, and dates that are not valid cookie dates are dropped.
