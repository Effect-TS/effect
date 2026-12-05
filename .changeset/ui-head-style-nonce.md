---
"effect": patch
---

Add `HtmlHead.style` for deduplicated inline `<style>` head entries, signed on the server with a CSP nonce from `HtmlServer.renderToHtml`'s `nonce` option or the `HtmlServer.Nonce` reference.
