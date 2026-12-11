---
"effect": patch
---

`HtmlPlay` gains `release(key)`, which sends `keyup` along the route `press` sends `keydown`, and `frame`, `frames(count)` and `framesUntil(locator | predicate, { delta, max })`, which fire animation frames with no layer besides `TestHost.layer()`. `Play` gains `model`, an Effect that settles and reads the root's Model, failing with `RootCrashed` at the test's call when the root has crashed. `TestAnimationFrames.fire` now returns how many listeners ran, so a custom `TestAnimationFrames` must return the count too, and a helper typed `Effect<void>` should wrap `TestAnimationFrames.fire` in `Effect.asVoid`.
