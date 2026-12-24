---
"effect": patch
---

Fix `Stream.throttle` and `Stream.throttleEffect` with the `"enforce"` strategy dropping chunks when `duration` is zero or `units` is infinite.
