---
"effect": patch
---

Fix `Duration.times`, `Duration.divide` and `Duration.divideUnsafe` being off by a nanosecond or more for nanosecond-backed durations scaled by a fractional number.
