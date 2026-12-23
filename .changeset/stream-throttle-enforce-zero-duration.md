---
"effect": patch
---

Fix `Stream.throttle` with the `"enforce"` strategy and a zero `duration` dropping chunks pulled without the clock advancing.
