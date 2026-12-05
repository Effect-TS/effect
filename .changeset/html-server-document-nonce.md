---
"effect": patch
---

Pass `{ nonce }` as the third argument to `HtmlServer.document` to add the response's CSP nonce to the hydration state script; set `noncePlaceholder` to also replace a token in the static template. With `virtual:effect/ui/document`, pass these options as the second argument; `noncePlaceholder` defaults to Vite's `html.cspNonce`.
