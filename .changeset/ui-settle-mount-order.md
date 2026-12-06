---
"effect": patch
---

Fix initially open `Dialog` components rendered by `Component.lazy` ignoring pointer input on first open. The dialog now accepts input while the background stays inert.
