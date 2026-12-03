---
"effect": minor
---

Add Content Security Policy nonces to `HtmlServer.document`. Pass the per-response nonce in `DocumentOptions` to set it on the hydration state script and replace a placeholder in the static HTML template. `virtual:effect/ui/document` uses Vite's `html.cspNonce` as its default placeholder.
