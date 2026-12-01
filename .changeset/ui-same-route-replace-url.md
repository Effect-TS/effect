---
"effect": patch
---

Allow `router.replace(route)` and `router.navigate(href, { replace: true })` in `effect/ui` to remove undeclared search parameters omitted from the target URL, even when the route is unchanged. This updates the current history entry and router location without starting a navigation; a pending navigation for that entry settles with the updated URL.
