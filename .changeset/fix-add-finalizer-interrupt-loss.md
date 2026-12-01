---
"effect": patch
---

Fix `Effect.addFinalizer` losing interrupts that arrive while a finalizer runs, leaking the acquirer's FiberRefs when a finalizer throws synchronously, and applying the acquirer's supervisor twice.
