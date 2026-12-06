---
"effect": patch
---

Add `HtmlHead.style` for deduplicated inline styles with server CSP nonces supplied through `HtmlServer.renderToHtml`'s `nonce` option or `HtmlServer.Nonce`. Hydration reuses server styles and retains their nonce for client-created styles.
