---
"effect": patch
---

Make `Route` printing throw for a `:name` param of `""`, `"."` or `".."` instead of silently emitting a URL that parses to another route.
