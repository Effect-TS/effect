---
"effect": patch
---

Fix `HtmlServerVite` builds with `serverOutDir` so requests for a non-prerendered `/` reach the server handler on hosts that serve static files first.
