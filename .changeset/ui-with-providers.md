---
"effect": patch
---

Add `Component.withProviders`, which hosts shared-state owners on a component, usually the root, so every component under it can read and send to them without wrapping the view.
