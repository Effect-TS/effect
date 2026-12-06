---
"effect": patch
---

Fix a hoverable `Tooltip`, `PreviewCard` or `NavigationMenu` inside a shadow root never closing after the pointer leaves, and its safe triangle not working there. A `PreviewCard` there also no longer closes as `trigger-removed` when the page changes elsewhere.
