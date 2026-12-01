---
"effect": patch
---

Make `Route.union` in `effect/ui` resolve malformed path escapes to the `"/*"` catch-all under the route base, preserving malformed segments in `params["*"]`.
