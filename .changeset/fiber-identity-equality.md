---
"effect": patch
---

Fibers compare and hash by identity, so `Equal.equals` on fibers no longer throws or walks their runtime state when a `Supervisor` keeps track of them.
