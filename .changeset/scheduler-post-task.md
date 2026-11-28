---
"effect": patch
---

Fibers that yield in browsers use `scheduler.postTask` where available instead of the clamped `setTimeout`. `Effect.fn` with pipeables, data-last `dual` calls, `HashMap.set`, fiber waits, `Queue.offer`, `Queue.take`, `Pool.get` and `Effect.scoped` also run faster.
