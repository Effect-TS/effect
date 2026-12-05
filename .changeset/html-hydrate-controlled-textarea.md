---
"effect": patch
---

Fix controlled `<textarea>` fields becoming blank after SSR hydration with `HtmlHydrate`, so displayed text and form submissions retain the model's value.
