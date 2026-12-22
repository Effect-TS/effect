---
"effect": patch
---

`effect/ui` routes now replace unpaired surrogates with U+FFFD when printing path parameters, wildcards and search values, instead of throwing `URIError`.
