---
"effect": patch
---

Fix `HtmlServer` rendering of `style`, `script` and other text or void tags inside SVG and MathML, so their text is escaped and later siblings keep their place when the browser parses the page.
