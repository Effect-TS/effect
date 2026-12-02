---
"effect": patch
---

Ensure finalized `HashMap` snapshots remain isolated from subsequent updates and removals on their source batch, including when custom key equality forks, finalizes, or writes to the source during a write.
