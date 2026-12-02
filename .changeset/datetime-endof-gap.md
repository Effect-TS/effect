---
"effect": patch
---

Fix `DateTime.endOf` returning a timestamp in the next period when a forward time zone transition skips the final wall-clock millisecond, clamping to the last instant before the gap instead.
