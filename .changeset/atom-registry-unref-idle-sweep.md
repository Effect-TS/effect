---
"effect": patch
---

Unref idle sweep timers in `AtomRegistry` so pending sweeps do not keep Node processes alive.
