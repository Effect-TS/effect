---
"effect": patch
---

Fix `Router.prefetch` failing on pages that read shared atoms or shared state from ancestor components. Shared atoms use the declaring component's `AtomRegistry`; readers behind `Component.provide` are skipped without an error when that registry is absent.
