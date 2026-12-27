---
"effect": patch
---

Fix closing a scope from another fiber, and `Context.merge` of contexts derived from the same parent, copying every service in the context.
