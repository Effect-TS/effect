---
"effect": patch
---

Fix `HtmlServerVite` emitting an empty `index.html` template that prevents static-first hosts from calling the server handler at a dynamic root. Prerendered pages and static-only builds are unchanged.
