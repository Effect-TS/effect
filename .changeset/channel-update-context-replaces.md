---
"effect": patch
---

Fix `Channel.updateContext` and `Stream.updateContext` to run with the context the function returns, so they can remove services. They merged it into the current context, so a service left out of it stayed visible.
