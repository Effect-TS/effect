---
"effect": patch
---

Fix `Duration.times` with a fractional multiplier being one nanosecond off for nanosecond-backed durations longer than about two hours.
