---
"effect": patch
---

Export `Query.makeSignal` and `Query.SettableSignal` from `effect/ui` for custom connectivity and visibility sources. `makeSignal` now delivers changes to the remaining listeners when one throws and rethrows the error in a microtask.
