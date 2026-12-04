---
"effect": patch
---

`HtmlServerVite` now removes the unfilled client `index.html` when building with `serverOutDir`, so a root that isn't prerendered reaches `handler` on hosts that serve static files first.
