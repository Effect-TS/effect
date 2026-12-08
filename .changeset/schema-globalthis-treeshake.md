---
"effect": patch
---

Unused `Schema.RegExp`, `Schema.URL`, `Schema.File`, `Schema.URLSearchParams` and `Schema.Uint8Array` (and the Base64 codec it links) are now dropped by esbuild and Bun when they are not imported.
