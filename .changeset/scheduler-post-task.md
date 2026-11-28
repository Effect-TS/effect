---
"effect": patch
---

Fibers that yield in browsers use `scheduler.postTask` where available instead of the clamped `setTimeout`. `Effect.fn` with pipeables, data-last `dual` calls, `HashMap.set`, fiber waits, `Queue.take`, `Pool.get` and `Schema` decoding of structs and of arrays of plain items such as `Schema.String` also run faster.
