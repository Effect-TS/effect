---
"effect": patch
---

Fix `BrowserHost` creating `h.el` descendants such as `title`, `a`, and `feDropShadow` in the HTML namespace under `<svg>`. Preserve SVG namespaces during updates, including while children are kept alive outside the document.
