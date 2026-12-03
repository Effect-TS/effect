---
"effect": patch
---

Preserve already integral numbers in `Number.round` when rounding at non-negative finite precision, avoiding floating-point precision loss and overflow from intermediate scaling.
