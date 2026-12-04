---
"effect": patch
---

Stop idle `EntityReaper` and SQL `PersistedQueue` lock-refresh fibers from scheduling periodic sleeps.
