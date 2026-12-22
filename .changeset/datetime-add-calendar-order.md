---
"effect": patch
---

Fix `DateTime.add` and `DateTime.subtract` applying weeks and days before months and years, which could give the wrong date when they were combined.
