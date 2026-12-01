---
"effect": patch
---

Preserve SVG element namespaces for `h.el` descendants under `<svg>` in `BrowserHost`, keeping HTML integration point children (`foreignObject`, `desc`, `title`) in HTML and re-entering SVG on nested `<svg>`.
