---
"effect": patch
---

Add `Html.innerHtmlUnsafe` for trusted markup and reject `innerHTML` and `outerHTML` in `prop` and `props` on built-in HTML and SVG elements.

Use `h.div.pipe(Html.innerHtmlUnsafe(sanitizedHtml))` for HTML-only sources. To replace the container, render a different element in the view.
