---
"effect": patch
---

Route malformed percent-escapes in URL path segments to the union's `"/*"` catch-all route in `effect/ui`'s `Route.union`, keeping the malformed segment as written in `params["*"]`.
