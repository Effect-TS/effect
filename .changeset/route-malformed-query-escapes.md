---
"effect": patch
---

Fix `Route.resolve` falling back to the catch-all for malformed percent-escapes in undeclared query parameters. Declared fields with malformed values are reported in `invalid` for URL cleanup if they can decode as absent; otherwise, resolution still falls back to the catch-all.
