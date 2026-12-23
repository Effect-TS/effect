---
"effect": patch
---

Fix `Match.exhaustive` accepting object patterns that miss an absent optional key, which threw at runtime. Handle the absent key with `Match.not` or `Match.orElse`.
