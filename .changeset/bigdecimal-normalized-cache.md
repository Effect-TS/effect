---
"effect": patch
---

Fix a stack overflow when a recursive walk over enumerable properties reaches a normalized `BigDecimal`: the normalization cache is now non-enumerable.
