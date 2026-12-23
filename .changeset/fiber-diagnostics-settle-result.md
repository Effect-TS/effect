---
"effect": patch
---

`FiberDiagnostics.settle` now returns whether the observed fibers settled, instead of `void`. Repeat it until it returns `true`, with `Effect.timeout`, to wait for pending fibers up to a time limit.
