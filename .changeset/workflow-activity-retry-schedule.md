---
"effect": patch
---

Add `schedule` support to `Activity.retry`, using `DurableClock` to suspend workflows during long retry delays.
