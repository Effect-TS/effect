---
"effect": patch
---

Stop `EntityReaper` from scheduling periodic sleeps when no entities are resident, and SQL `PersistedQueue` from doing so when no elements are held. This avoids unnecessary timer wakeups during long `TestClock` advances.
