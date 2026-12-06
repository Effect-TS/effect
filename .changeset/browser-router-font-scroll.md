---
"effect": patch
---

Fix `BrowserRouter` restoring the scroll position short on back and forward while web fonts load. When fallback fonts leave the page too short, it scrolls to the saved position again once the fonts load, unless the reader, the page or a navigation has moved on.
