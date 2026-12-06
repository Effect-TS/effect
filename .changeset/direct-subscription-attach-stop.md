---
"effect": patch
---

Close a direct `Subscription` that stops itself during `attach`, preventing it from starting and leaking resources.
