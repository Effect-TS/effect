---
"effect": patch
---

Fix `Stream.throttle` with the `"enforce"` strategy admitting chunks early when the system clock moves backward. Positive refill intervals now use monotonic time.
