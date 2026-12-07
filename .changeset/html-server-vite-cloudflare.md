---
"effect": patch
---

Fix `HtmlServerVite` answering dev page requests with HTTP 500 when another plugin, such as `@cloudflare/vite-plugin`, runs the `ssr` environment.
