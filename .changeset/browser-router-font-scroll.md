---
"effect": patch
---

Fix `BrowserRouter` stopping short of the saved scroll position on back and forward while web fonts load. It now scrolls there again once they load, unless the reader, the page or a navigation moves on.
