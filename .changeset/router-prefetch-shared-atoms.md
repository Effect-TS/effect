---
"effect": patch
---

`Router.prefetch` now resolves `UiAtom` shared reads from the declarer's `AtomRegistry` and tree owners at or above the declarer during prefetch walks, silently skipping readers behind `Component.provide` when the declarer has no registry.
