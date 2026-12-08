---
"effect": patch
---

Avoid forking fibers for empty child scopes and immediate `Exit` finalizers during parallel scope teardown.
