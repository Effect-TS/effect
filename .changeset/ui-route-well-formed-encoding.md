---
"effect": patch
---

Print unpaired surrogates in `ui` Route params, rest parts and search values as U+FFFD instead of throwing a `URIError` from `encodeURIComponent`.
