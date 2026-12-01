---
"effect": patch
---

Allow same-route `Router.replace` and `router.navigate(href, { replace: true })` in `effect/ui` to rewrite the current history entry and router location URL (dropping undeclared query parameters) without starting a navigation. Pending navigations now settle with the rewritten entry URL.
