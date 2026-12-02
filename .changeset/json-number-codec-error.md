---
"effect": patch
---

Fix `Schema.toCodecJson` for `Schema.Number` so invalid string inputs report the full `number | "Infinity" | "-Infinity" | "NaN"` expectation instead of omitting `number`.
