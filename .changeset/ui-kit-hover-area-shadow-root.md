---
"effect": patch
---

Fix hoverable `Tooltip`, `PreviewCard`, and `NavigationMenu` popups in shadow roots so they stay open while the pointer crosses the safe triangle and close when it leaves the hover area. A `PreviewCard` in a shadow root now detects trigger removal without closing when unrelated elements change elsewhere on the page.
