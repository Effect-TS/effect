---
"effect": patch
---

Fibers that yield in browsers use `scheduler.postTask` where available instead of the clamped `setTimeout`. `Effect.fn` with pipeables, data-last `dual` calls, `HashMap.set`, fiber waits, `Queue.offer` on a full bounded queue and `Schema` decoding of structs and arrays of plain fields such as `Schema.String` also run faster.
