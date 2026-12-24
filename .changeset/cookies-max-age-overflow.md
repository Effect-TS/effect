---
"effect": patch
---

Fix `Cookies.mergeIntoArray` storing a cookie with a very large `Max-Age` that is then never sent.
