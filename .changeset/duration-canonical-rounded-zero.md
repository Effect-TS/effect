---
"effect": patch
---

`Duration.divide` and `Duration.divideUnsafe` now accept fractional divisors for nanosecond-precision durations, returning the result rounded to the nearest nanosecond instead of `None` or `Duration.zero`.
