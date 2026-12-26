---
"effect": patch
---

Fix `Cookies.mergeIntoArray` storing cookies that are never sent when their `Max-Age` is outside the range of `Date`.
