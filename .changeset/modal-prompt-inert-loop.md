---
"effect": patch
---

Fix a modal `Dialog` or `Drawer` freezing the page when the pointer enters a browser extension's prompt that removes `inert` from itself, as 1Password's does.
