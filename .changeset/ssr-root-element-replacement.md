---
"effect": patch
---

Fix `ssr` from `effect/ui/html/testing` succeeding when hydration replaces a view's top-level server-rendered nodes; it now fails with `SsrError`.
