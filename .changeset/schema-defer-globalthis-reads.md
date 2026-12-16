---
"effect": patch
---

Defer `globalThis` constructor lookups in `Schema.RegExp`, `Schema.URL`, `Schema.File`, `Schema.URLSearchParams`, and `Schema.Uint8Array` to validation time so unused built-ins tree-shake cleanly.
