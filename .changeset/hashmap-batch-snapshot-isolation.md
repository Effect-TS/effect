---
"effect": patch
---

Keep finalized `HashMap` snapshots unchanged after later updates or removals in the source batch. Also preserve snapshots and completed writes when custom key equality forks, finalizes, or writes to that batch.
