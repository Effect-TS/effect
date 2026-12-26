---
"effect": patch
---

Avoid copying services in `Context.merge` when both contexts extend the same large base map with divergent overlays, such as when closing a `Scope` from a different fiber than the one that acquired it.
