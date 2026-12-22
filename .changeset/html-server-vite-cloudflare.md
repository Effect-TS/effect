---
"effect": patch
---

Fix `HtmlServerVite` dev page requests failing with HTTP 500 when a plugin such as `@cloudflare/vite-plugin` runs the `ssr` environment.
