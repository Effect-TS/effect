---
"effect": patch
---

Park `EntityReaper` when no finite-idle entities are resident and park SQL `PersistedQueue` lock refresh when no elements are held, avoiding unnecessary periodic wakeups while idle.
