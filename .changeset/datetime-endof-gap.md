---
"effect": patch
---

Fix `DateTime.endOf` returning a timestamp in the next period when a forward time zone transition skips the period’s final wall-clock millisecond. It now returns the last instant before the gap.
