---
"effect": patch
---

`HtmlServer.document` and `virtual:effect/ui/document` now add the CSP nonce from `HtmlServer.Nonce` (via the new `Rendered.nonce`) to the hydration state script and replace Vite's `html.cspNonce` placeholder in the template. Pass `{ nonce }` to override it, or `""` to suppress it.
