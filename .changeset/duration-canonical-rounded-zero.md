---
"effect": patch
---

Fix durations that round to zero so they behave like `Duration.zero` in arithmetic and serialize to the same value.
