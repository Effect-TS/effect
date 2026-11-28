---
"effect": patch
---

Fibers that yield in browsers use `scheduler.postTask` where available instead of the clamped `setTimeout`. `Effect.fn` with pipeables, data-last `dual` calls, `HashMap.set`, fiber waits, `Effect.onExit` finalizers that return `Effect.void` and returning a `Pool` item nobody is waiting for also run faster.
