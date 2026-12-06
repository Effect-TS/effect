---
"effect": patch
---

Move focus into dialogs opened with `.modal(true)` or `.open(true)` in `TestHtmlHost` and `HtmlPlay`, so `press` reaches their key handlers. Restore the previously focused element on close when it remains focusable; non-modal dialogs restore focus only if focus is still inside them.
