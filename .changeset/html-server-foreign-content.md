---
"effect": patch
---

Fix `HtmlServer` output for SVG and MathML so the browser preserves text in elements such as `style` and `script`. Elements such as `source` now have closing tags, preventing later siblings from becoming their children.
