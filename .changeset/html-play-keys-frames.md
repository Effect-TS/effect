---
"effect": patch
---

`HtmlPlay` adds `release(key)` and the `frame`, `frames` and `framesUntil` steps, which need only `TestHost.layer()`, and `Play` adds `model`, which fails with `RootCrashed` once the root has crashed. `TestAnimationFrames.fire` now returns how many listeners ran, so custom `TestAnimationFrames` implementations must return that count, and helpers typed `Effect<void>` should wrap the call in `Effect.asVoid`.
