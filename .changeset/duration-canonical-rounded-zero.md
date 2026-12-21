---
"effect": patch
---

Fix `Duration.divide` and `Duration.divideUnsafe` so fractional divisors work on nanosecond-precision durations, instead of returning `None` or `Duration.zero`.
