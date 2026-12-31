---
"effect": patch
---

Fix a fiber hanging forever when it closes its own scope from a child fiber, for example with `Effect.timeout`, `Effect.race` or `Effect.all`, and a fiber of a `FiberSet`, `FiberMap` or `FiberHandle` hanging when it closes that scope.
