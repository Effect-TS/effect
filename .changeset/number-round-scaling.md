---
"effect": patch
---

Fix `Number.round` changing already rounded numbers, such as `Number.round(100000, -5)`, and returning `NaN` or `Infinity` for extreme precisions.
